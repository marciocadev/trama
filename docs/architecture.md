# Architecture

Trama has two parts that meet in one SQLite file, `.trama/local/trama.db`, inside the user's project.

- **Plugin** (`plugin/`, sources in `packages/plugin-src`): runs inside Claude Code. The MCP server receives the plan and waits for the user. The hooks block edits that have no approved step and record the ones that happen.
- **App** (phases 1 and 2): starts Claude, shows the plan and writes the user's decisions.

`packages/core` holds the schema, the rules and all the SQL. The plugin bundles it; the engine will import it. The user's decisions live apart, in `@trama/core/decisions`, and the plugin never imports that module, so nothing Claude can call is able to approve.

## How a prompt runs

1. The app stores the prompt and starts `claude -p` with `TRAMA_RUN_ID` set to the id of that prompt.
2. `SessionStart` registers the session (`hooks_seen_at`) and injects the rules and the `session_id`.
3. `UserPromptSubmit` finds the prompt through `TRAMA_RUN_ID`. Without it, the prompt came from the terminal and gets a new row.
4. Claude calls `plan_propose`. The server polls the database every second until another process decides.
5. `step_start` makes a step active. `PreToolUse` denies edits without one, allows edits in its scope and leaves the others to the user.
6. `PostToolUse` records the change under the active step. `step_finish` closes the step.

A new prompt withdraws the active step, so an old approval never covers new work.

Every hook and tool call opens the database again and looks for `.trama/` from `CLAUDE_PROJECT_DIR` up. That is why `/trama:on` works without restarting the session: the server was already running, and finds the folder on its next call.

## Phase 0 results

Measured on 2026-12-22 with Claude Code 2.1.356 on WSL2 (Ubuntu), Node 26.13.0, model `haiku`. The unit tests also pass on Node 22.13.0. Repeat with `pnpm simulate`.

| Question                                              | Result                                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Do the manifests pass `validate --strict`?            | Yes, both                                                                          |
| Does `claude -p --plugin-dir` load hooks and server?  | Yes. Tools are named `mcp__plugin_trama_trama__*`                                  |
| Is the server connected in the first turn?            | Yes: `connected` in `system/init` in every run. No workaround needed               |
| Can `plan_propose` wait more than 3 minutes?          | Yes: approved by another process after 190 s, and Claude finished in the same turn |
| Are edits without an active step denied?              | Yes. With one, they are allowed and recorded under it                              |
| Can another process answer `PermissionRequest`?       | Yes, both ways. Claude receives the denial message                                 |
| Does `/trama:on` work in the terminal?                | Yes, in the same session. The hook receives the text as typed, `/trama:on`         |
| Do hooks run twice when the plugin is also installed? | No. `--plugin-dir` replaces the installed copy, even with another path and version |

The last test used a separate `CLAUDE_CONFIG_DIR` and a local fake of the Messages API, so nothing was installed in the user's configuration. It counted `hook_started` events: one per event and tool call, with and without the installed copy. `/trama:on` was typed in a real interactive session in tmux. Neither is part of `pnpm simulate`.

### Facts to build on

- **SessionStart runs before `system/init`.** The engine can check `hooks_seen_at` as soon as `init` arrives.
- **`--permission-mode manual` is reported as `default`** in `system/init` and in hook inputs.
- **Trama's tools are deferred.** Claude calls `ToolSearch` before the first one, which costs one extra step per session.
- **The bare `/on` is not a command**, because the skill has no `name` in its frontmatter. Do not add one: it would create a way to run the skill without the hook recognising it.
- **Background results arrive as prompts.** In the interactive terminal, `plan_propose` moves to the background after two minutes. When it ends, Claude Code fires `UserPromptSubmit` with a text that starts with `<task-notification>`. The input has no other field to tell it apart, so the hook skips that prefix. In `-p` the call stays in the foreground.
- **The stream has `tool_progress` heartbeats** every 30 s while a tool waits, useful to show that a run is alive.

### Known limit: a hook that cannot run does not block

`PreToolUse` denies an edit when Trama fails inside the hook, for example with a damaged database. It cannot do that when the process does not run at all, for example when `node` is not on the `PATH`. Measured with a missing script:

| Permission mode | `onFailure` | Edit                                 |
| --------------- | ----------- | ------------------------------------ |
| `manual`        | not set     | Goes to the normal permission prompt |
| `acceptEdits`   | not set     | **Goes through**                     |
| `acceptEdits`   | `"block"`   | Blocked                              |

**Decision (2026-12-22):** `hooks.json` does not set `onFailure`. With `"block"`, a missing `node` would also stop edits in projects that do not use Trama, because the hook is what checks for `.trama/`, and the plugin must not interfere there. It would also need Claude Code 2.1.295 or later. The app runs in `manual` mode, so the gap only affects terminal users in `acceptEdits` mode. The plugin's README says so.

### Left for phase 1

Diffs and stored file contents, files changed by `Bash`, the `Stop` hook, cycle detection, partial approval, and delivery of pending decisions in the terminal.
