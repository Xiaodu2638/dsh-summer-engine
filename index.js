/**
 * Summer Engine gate for DeepSeek Harness.
 *
 * The MCP client row in `cordis.patch.yml` connects the Summer editor, and this
 * plugin controls when that connection is allowed to matter:
 *
 *   - `/summer on|off|status` writes or reads a marker file in the project,
 *   - a tool guard denies `mcp__summer__*` calls in projects that did not opt in,
 *   - a skill provider serves the Summer game-dev library only for opt-in projects.
 *
 * Opt-in is the default: a project without the marker file is disabled, so
 * installing this bundle never changes behavior in unrelated workspaces.
 *
 * @module dsh-summer-engine
 */

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const name = 'summer-engine-gate'
export const inject = ['tools', 'skills', 'commands', 'workingDirectory']

/** Provider rank for the local filesystem convention (custom root). */
const CUSTOM_RANK = 300

const DEFAULT_MARKER = '.dsh/summer.json'
const DEFAULT_TOOL_PREFIX = 'mcp__summer__'

/**
 * Parse the YAML frontmatter of a SKILL.md.
 *
 * Summer's skills use one-line quoted scalars exclusively (verified across all
 * 133 skills), so a full YAML parser would be a dependency without a payoff.
 * Anything else falls back conservatively rather than guessing.
 */
function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return undefined
  const body = match[1]
  const read = (key) => {
    const line = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(body)
    if (!line) return undefined
    let value = line[1].trim()
    const quoted = /^(["'])(.*)\1$/s.exec(value)
    if (quoted) value = quoted[2]
    return value
  }
  const asBoolean = (value) => {
    if (value === undefined) return undefined
    if (/^(true|yes|on|1)$/i.test(value)) return true
    if (/^(false|no|off|0)$/i.test(value)) return false
    return undefined
  }
  return {
    name: read('name'),
    description: read('description'),
    whenToUse: read('whenToUse') ?? read('when-to-use'),
    userInvocable: asBoolean(read('user-invocable')),
    modelInvocable:
      asBoolean(read('disable-model-invocation')) === true ? false : undefined,
  }
}

/** Which ancestor directory of `dir` owns the marker, and whether it opts in. */
async function markerState(dir, markerFile) {
  let current = dir
  for (;;) {
    const path = join(current, markerFile)
    try {
      const raw = await readFile(path, 'utf8')
      let enabled = false
      try {
        enabled = JSON.parse(raw)?.enabled === true
      } catch {
        // A malformed marker is a disabled project, not an enabled one.
        enabled = false
      }
      return { known: true, enabled, path, root: current }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        return { known: true, enabled: false, path, root: current }
      }
    }
    const parent = dirname(current)
    if (parent === current) return { known: true, enabled: false, path: undefined }
    current = parent
  }
}

async function writeMarker(dir, markerFile, enabled) {
  const path = join(dir, markerFile)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify({ enabled }, null, 2)}\n`, 'utf8')
  return path
}

export function apply(ctx, config) {
  const markerFile = String(config?.markerFile ?? DEFAULT_MARKER)
  const toolPrefix = String(config?.toolPrefix ?? DEFAULT_TOOL_PREFIX)
  const skillsRoot = String(config?.skillsRoot ?? '')
  const log = ctx.logger

  /** sessionId -> whether its project opted in */
  const enabledByAgent = new Map()
  /** sessionId -> the session's project directory */
  const dirByAgent = new Map()
  /** skillsRoot -> parsed candidates, or undefined when not scanned yet */
  let skillCache

  let invalidateSkills = () => {}

  const projectDirFor = async (agent) => {
    if (agent === undefined) return undefined
    const id = String(agent.id)
    const cached = dirByAgent.get(id)
    if (cached !== undefined) return cached
    try {
      const dir = await ctx.workingDirectory.ensure(agent)
      if (typeof dir === 'string' && dir.length > 0) {
        dirByAgent.set(id, dir)
        return dir
      }
    } catch (error) {
      log?.warn?.('[summer] could not resolve the working directory: %s', String(error))
    }
    return undefined
  }

  const refreshAgent = async (agent) => {
    const dir = await projectDirFor(agent)
    if (dir === undefined) return undefined
    const state = await markerState(dir, markerFile)
    enabledByAgent.set(String(agent.id), state.enabled)
    return { dir, state }
  }

  const scanSkills = async () => {
    if (skillCache !== undefined) return skillCache
    if (!skillsRoot) return (skillCache = [])
    let entries
    try {
      entries = await readdir(skillsRoot, { withFileTypes: true })
    } catch (error) {
      log?.warn?.('[summer] cannot read the skills directory %s: %s', skillsRoot, String(error))
      return (skillCache = [])
    }
    const candidates = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(skillsRoot, entry.name)
      let text
      try {
        text = await readFile(join(dir, 'SKILL.md'), 'utf8')
      } catch {
        continue
      }
      const front = parseFrontmatter(text)
      if (!front || !front.name || !front.description) continue
      candidates.push({
        name: front.name,
        description: front.description,
        ...(front.whenToUse === undefined ? {} : { whenToUse: front.whenToUse }),
        invocation: {
          modelInvocable: front.modelInvocable !== false,
          userInvocable: front.userInvocable !== false,
        },
        source: 'custom',
        provider: 'summer-skills',
        rank: CUSTOM_RANK,
        locator: { dir },
      })
    }
    candidates.sort((a, b) => a.name.localeCompare(b.name))
    skillCache = candidates
    log?.info?.('[summer] loaded %d Summer skills', candidates.length)
    return candidates
  }

  const disposers = []

  // ---- /summer -----------------------------------------------------------

  disposers.push(
    ctx.commands.register({
      name: 'summer',
      description: 'Enable, disable, or inspect Summer Engine for the current project',
      input: { hint: 'on | off | status' },
      handler: async (invocation) => {
        const agent = invocation.agent
        const dir = await projectDirFor(agent)
        if (dir === undefined) {
          return { kind: 'error', text: 'summer: 无法确定当前会话的项目目录。' }
        }
        const action = String(invocation.rawInput ?? '').trim().toLowerCase()

        if (action === '' || action === 'status') {
          const state = await markerState(dir, markerFile)
          enabledByAgent.set(String(agent.id), state.enabled)
          const where = state.path ?? join(dir, markerFile)
          return {
            kind: 'success',
            text: [
              `Summer Engine：${state.enabled ? '已启用' : '未启用'}`,
              `项目目录：${state.root ?? dir}`,
              `标记文件：${where}`,
              state.enabled ? '' : '运行 /summer on 在此项目启用。',
            ]
              .filter(Boolean)
              .join('\n'),
          }
        }

        if (action !== 'on' && action !== 'off') {
          return { kind: 'error', text: `summer: 未知参数 "${action}"。用法：/summer on | off | status` }
        }

        const enabled = action === 'on'
        const path = await writeMarker(dir, markerFile, enabled)
        enabledByAgent.set(String(agent.id), enabled)
        skillCache = undefined
        invalidateSkills()
        return {
          kind: 'success',
          text: enabled
            ? `Summer Engine 已在此项目启用。\n标记文件：${path}\nSummer 技能与编辑器工具从现在起可用。`
            : `Summer Engine 已在此项目关闭。\n标记文件：${path}\n编辑器工具将被拒绝，Summer 技能不再出现。`,
        }
      },
    }),
  )

  // ---- tool guard --------------------------------------------------------

  disposers.push(
    ctx.tools.guard((exec) => {
      const toolName = exec?.name
      if (typeof toolName !== 'string' || !toolName.startsWith(toolPrefix)) return undefined
      const agent = exec?.agent
      if (agent === undefined) return undefined
      const enabled = enabledByAgent.get(String(agent.id))
      // Positively disabled projects are denied; an unobserved session is
      // allowed so a missing pre-step never bricks working tooling.
      if (enabled === true || enabled === undefined) return undefined
      return {
        reason:
          'Summer Engine 在当前项目未启用，编辑器工具不可用。运行 /summer on 启用，或 /summer status 查看状态。',
        info: { name: 'summer-engine', code: 'summer-disabled' },
      }
    }),
  )

  // ---- skills provider ---------------------------------------------------

  disposers.push(
    ctx.skills.registerProvider((control) => {
      invalidateSkills = control.invalidate
      return {
        name: 'summer-skills',
        async list(options) {
          const cwd = options?.cwd
          if (typeof cwd !== 'string' || cwd.length === 0) return []
          const state = await markerState(cwd, markerFile)
          if (!state.enabled) return []
          return scanSkills()
        },
        async get(candidate) {
          const dir = candidate?.locator?.dir
          if (typeof dir !== 'string') return undefined
          const content = await readFile(join(dir, 'SKILL.md'), 'utf8')
          return { ...candidate, content }
        },
      }
    }),
  )

  // ---- keep the per-session state warm -----------------------------------

  disposers.push(
    ctx.on('agent/created', async (payload) => {
      try {
        await refreshAgent(payload?.agent)
      } catch (error) {
        log?.warn?.('[summer] agent/created: %s', String(error))
      }
    }),
  )

  disposers.push(
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next?.()
      try {
        await refreshAgent(payload?.agent)
      } catch (error) {
        log?.warn?.('[summer] agent/pre-step: %s', String(error))
      }
      return decision
    }),
  )

  disposers.push(
    ctx.on('agent/disposed', (payload) => {
      const agent = payload?.agent
      if (agent === undefined) return
      const id = String(agent.id)
      enabledByAgent.delete(id)
      dirByAgent.delete(id)
    }),
  )

  // NOTE: deliberately no `skills/change` listener here.
  //
  // Calling control.invalidate() from inside a `skills/change` handler re-emits
  // that same event, which re-enters this handler: an unbounded recursion that
  // overflows the stack and corrupts the skill registry (observed as
  // "skills/change listener threw: RangeError: Maximum call stack size exceeded").
  //
  // Invalidation is already owned by the /summer command, which calls
  // invalidateSkills() exactly once per toggle. External marker edits are picked
  // up on the next list() because markerState() reads the file on every call.

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch (error) {
        log?.warn?.('[summer] cleanup: %s', String(error))
      }
    }
  }
}
