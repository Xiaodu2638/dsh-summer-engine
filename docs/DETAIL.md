# Summer Engine

Connects DeepSeek Harness to a running [Summer Engine](https://summerengine.com/) editor. The
bundle adds two things and gates both: the editor's MCP tools, and Summer's game-dev skill library.
Neither reaches a project until you opt that project in.

## Turn it on per project

```
/summer status     # which project, and whether Summer is on
/summer on         # enable for this project
/summer off        # disable for this project
```

The switch is a marker file inside the project itself:

```
<project>/.dsh/summer.json      { "enabled": true }
```

Consequences worth knowing:

- **Off by default.** A project without the marker is disabled, so installing this bundle does not
  change behavior in unrelated workspaces.
- **Per project, not per session.** Every session whose working directory sits in that project
  reads the same marker. Opening a session elsewhere is disabled again.
- **The nearest ancestor marker wins.** A marker in a parent directory applies to subdirectories,
  which is convenient for a monorepo and means a stray file high up can enable a lot.

## What "enabled" changes

| Capability | Disabled project | Enabled project |
|---|---|---|
| `mcp__summer__*` editor tools | Calls are refused with a reason | Calls run against the open editor |
| Summer skills (133 of them) | Absent from the skill catalog | Available, e.g. `export-and-ship`, `design-level` |

The skill library is served from Summer's own installation, not copied, so it tracks the installed
Summer version. A disabled project pays no discovery cost.

## Requirements

A running Summer Engine editor. The MCP tools talk to whichever editor instance is open, so the
plugin works across projects without pointing at a specific one.

## When Summer updates

This bundle stores absolute paths taken from `~/.summer/runtime.json`:

| Where | Field |
|---|---|
| `cordis.patch.yml` → `summer-engine-mcp` | `command` (Node), `args` (Summer's CLI) |
| `cordis.patch.yml` → `summer-engine-gate` | `skillsRoot` |

If Summer's runtime layout changes, read `~/.summer/runtime.json` and update those three values.
No code change is needed. A wrong path makes the MCP row fail to start, which surfaces as missing
`mcp__summer__*` tools rather than a broken profile.

## Troubleshooting

- **Tools listed but every call fails** — the editor is not running. Start Summer Engine; the
  client reconnects.
- **No `mcp__summer__*` tools at all** — the MCP row did not start. Check that the Node and CLI
  paths above still exist.
- **`/summer on` says it cannot determine the directory** — the session has no working directory
  yet. Open a project folder in the session first.
- **Skills did not appear after `/summer on`** — the catalog refreshes on the next model step;
  start a new turn.

## Limitations

- The tool guard is checked per call and reads state refreshed at the start of a step, so a project
  toggled in the middle of a turn can take until the next step to be reflected.
- Skills are discovered one directory deep (`<root>/<name>/SKILL.md`), matching Summer's layout.
- The skill library is Summer's MIT-licensed content served from its installation; this bundle does
  not redistribute it.
