# Summer Engine for DeepSeek Harness

Connect [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) to a running
[Summer Engine](https://summerengine.com/) editor: the editor's MCP tools plus Summer's game-dev
skill library — **switched on per project**.

## Why per project

Installing a Summer MCP server globally would put 94 editor tools and 133 game-dev skills in front
of every agent in every workspace. That is noise everywhere except where you are actually building a
game.

This plugin is **off by default**. A project opts in with one command:

```
/summer on        # enable for this project
/summer status    # which project, and whether Summer is on
/summer off       # disable again
```

The switch is a file inside the project itself:

```json
// <project>/.dsh/summer.json
{ "enabled": true }
```

Consequences:

- **Off by default.** A project without the marker is disabled, so installing the bundle changes
  nothing in unrelated workspaces.
- **Per project, not per session.** Every session whose working directory sits in that project reads
  the same marker.
- **The nearest ancestor marker wins**, so a marker in a parent directory covers subdirectories.

## What "enabled" changes

| Capability | Disabled project | Enabled project |
|---|---|---|
| `mcp__summer__*` editor tools | Calls are refused with a reason | Calls run against the open editor |
| Summer skills (133) | Absent from the skill catalog | Available, e.g. `export-and-ship`, `design-level` |

Skills are served from Summer's own installation rather than copied, so they track the installed
Summer version. A disabled project pays no discovery cost.

## Requirements

- A running Summer Engine editor (the MCP server attaches to whichever editor instance is open).
- Summer Engine CLI installed, which provides the Node runtime and `dist/bin/summer.js`.

## Install

```bash
dsh plugin install /absolute/path/to/dsh-summer-engine
```

Or add the directory through **Plugins → Add plugin** in the DSH desktop app.

**No configuration needed.** [`cordis.patch.yml`](cordis.patch.yml) resolves every path at load time,
so the same package works on any machine where Summer Engine is installed:

| Field | Resolved from |
|---|---|
| `command` | `node` from `~/.summer/runtime.json` — Summer's own Node |
| `args` | `cli` from the same file |
| `skillsRoot` | `library/skills` beside that `cli` path |

Both values are validated with `fs.existsSync` before use, so a missing or stale `runtime.json`
yields an empty string and the MCP row fails to start quietly while the rest of the profile keeps
working.

> **Why not `process.execPath`?** DSH Desktop runs under Electron, so `process.execPath` is the
> DSH application binary (`DSH NEXT.exe`), not a Node executable — spawning it starts a second DSH
> window that exits immediately. Summer ships a matching Node next to its CLI and records both in
> `runtime.json`, which is what this bundle reads.


## When Summer updates

Nothing to do. Paths come from Summer's own `runtime.json`, which its CLI rewrites on upgrade. A
stale or missing entry surfaces as missing `mcp__summer__*` tools rather than a broken profile —
`failOnStartupError` is `false` on purpose so a closed editor never takes the whole profile down.

To confirm resolution, check the running MCP row, or evaluate the same expression yourself:

```bash
node -e "const os=require('os'),fs=require('fs'),p=require('path');console.log(JSON.parse(fs.readFileSync(p.join(os.homedir(),'.summer','runtime.json'),'utf8')).cli)"
```


## How it works

| Row / file | Role |
|---|---|
| `summer-engine-mcp` | `@deepseek-ai/dsh-mcp-client` using stdio, `serverName: summer` |
| `summer-engine-gate` | [`index.js`](index.js): `/summer`, the tool guard, the skill provider |
| `locale/{en,zh}.json` | Plugin manager title, description, detail page |
| `docs/DETAIL.md` | The in-app detail page |
| `icon.svg` | 36×36 icon |

`index.js` registers three things:

1. **`/summer`** (`ctx.commands.register`) writes and reads the project marker.
2. **A tool guard** (`ctx.tools.guard`) denies `mcp__summer__*` calls in projects that did not opt
   in. The guard is synchronous, so per-session enabled state is computed ahead of it in the async
   `agent/created` and `agent/pre-step` hooks and cached.
3. **A skill provider** (`ctx.skills.registerProvider`) whose `list()` returns Summer's 133 skills
   only when the marker is enabled.

## Notes

- The tool guard reads state refreshed at the start of a step, so a project toggled mid-turn can take
  until the next step to be reflected.
- Skills are discovered one directory deep (`<root>/<name>/SKILL.md`), matching Summer's layout.
- The skill library is Summer's MIT-licensed content served from its installation; this bundle does
  not redistribute it.
- The icon is original artwork, not Summer's brand mark.

## License

MIT
