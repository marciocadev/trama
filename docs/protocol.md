# Protocol between the app and the engine

The app starts one engine per project, in the project's folder and in the same system as the project:

```bash
node engine.mjs --plugin <folder of the plugin> [--claude <executable>]
```

Without `--claude`, the engine looks for the installed one each time it needs it.

They exchange one JSON object per line: requests on stdin, responses and events on stdout. Logs go to stderr only. Closing stdin stops the engine, and the engine stops Claude first.

The schemas in `packages/core/src/protocol.ts` are the source of truth, and the engine checks every message in both directions with them. The file has no Node imports, so the interface can use it too.

## Requests

Each request has an `id`, an integer chosen by the app, and an `op`. The response carries the same `id`. Responses may arrive in another order.

| `op`                | Fields                                                     | `data` in the response                               |
| ------------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| `project.open`      |                                                            | `ProjectView`. Creates no files                      |
| `project.enable`    | `history`                                                  | `ProjectView`. Creates `.trama/`                     |
| `prompt.submit`     | `text`, `images?`, `model?`, `effort?`, `auto?`, `direct?`, `resume?` | `{ promptId }`                                       |
| `prompt.image`      | `promptId`, `index` from zero                              | The image, `{ type, data }`                          |
| `prompt.cancel`     | `promptId`                                                 | `{}`                                                 |
| `prompt.list`       | `cursor?`                                                  | `{ prompts, nextCursor }`, newest first, 50 per page |
| `graph.get`         | `promptId`, or `null` for all                              | `Graph`                                              |
| `plan.decide`       | `planId`, `decision`                                       | `{}`                                                 |
| `permission.decide` | `requestId`, `allow`, `message?`, `always?`                | `{}`. Claude reads `message`                         |
| `change.content`    | `changeId`                                                 | `{ patch, before, after, skippedReason }`            |
| `change.review`     | `changeIds`, `reviewed`                                    | `{}`                                                 |
| `change.assign`     | `changeId`, `stepId`                                       | `{}`. Only from no step to a step of the same prompt |
| `undo.preview`      | `changeIds`                                                | `UndoPlan`. Writes nothing                           |
| `undo.apply`        | `changeIds`                                                | `{}`. All the files go back, or none does            |
| `checks.set`        | `command`, `limit` in milliseconds, `attempts`             | `{}`. An empty `command` checks nothing              |
| `checks.run`        | `promptId`                                                 | `{}`. Only after the prompt ended                    |
| `checks.stop`       |                                                            | `{}`                                                 |
| `models.list`       |                                                            | `{ models }`                                         |
| `plugin.installed`  |                                                            | `{ version }`                                        |
| `usage.total`       | `since`, in milliseconds                                   | `UsageTotal`, of the prompts that ended from then on |
| `files.search`      | `query`                                                    | `{ files }`, best match first, up to 50              |
| `files.list`        |                                                            | `{ files, truncated }`, without what git ignores     |
| `file.read`         | `file`, relative to the project                            | `FileText`, as the file is on disk, and who wrote it |

- `ProjectView` has the `platform` of the engine: `windows`, `macos` or `linux`. For a project in WSL it is `linux`, also when the app is on Windows.
- `project.open` also reads what is new in `.trama/history/`. Send it again after a pull.
- A prompt with `imported: true` came from there. It has no answer, evidence or text of its changes, and cannot be continued.
- `cursor` is the `nextCursor` of the page before.
- Send `project.open` first. Until the project is enabled, only `project.open`, `project.enable` and the ones for files work. `/trama:on` in a terminal enables it too; the events of its first prompt say so.
- `files.list` has up to 50,000 files, and 20,000 in a project without git. `truncated` says that there are more.
- `file.read` refuses what is outside the project after links are followed, `.trama` and folders. A link to somewhere else answers with where it leads. `text` and `skippedReason` are null when there is no file.
- `reasons` in `FileText` has the steps that changed the file and were not undone, newest first, and `blocks` has the lines of each one. A block with a null `reason` changed after the first recorded change, and no recorded one wrote it. A line without a block is one that Trama cannot tell about: it was there before, or came when a text was not kept or while a prompt runs.
- `resume` is the `sessionId` of an earlier prompt and continues that conversation. `model` is an alias or name that `claude --model` accepts; leave it out to use the user's default. An alias such as `opus` follows the newest version, and a full name such as `claude-opus-5-5` stays on one. `effort` is `low`, `medium`, `high`, `xhigh` or `max`; without it, Claude Code follows its own rules. With `auto`, Claude Code decides on commands from the first approved step on. With `direct`, it decides from the start, and the plans of the prompt start without waiting: they are `approved` when the app first sees them, and `plan.decide` is not needed.
- `images` has up to 10, in the order that Claude sees them. Each has a `type`, `image/png`, `image/jpeg`, `image/gif` or `image/webp`, and its bytes in `data` as base64, up to 2 MB before that. A prompt in the graph and in the list says only how many `images` it has, and `prompt.image` gives one of them. It answers with an error when the file is gone from this computer. A prompt of the terminal, or from the history, says 0.
- `models.list` has what the installed Claude Code offers to this user, in its order: `value` for `model`, a `name` with the version, the `efforts` that it accepts, whether it has `auto` mode, and whether it is an `earlier` version. It takes about a second, works before the project is enabled, and is empty when Claude Code does not say.
- `plugin.installed` has the version of the Trama plugin that the user installed in Claude Code, and null when it is not there or is turned off. The app does not need it, and does not update it.
- A prompt has what was `chosen`, `{ model, effort, auto, direct }`, where a null was left to Claude Code. The whole is null for a prompt of the terminal, or of version 0.4.0. `ran` has the model and the level that ran, as the hooks saw them: empty until the first tool or the answer, and with more than one when they changed on the way. A null `effort` there is a model without levels. A variable of the environment or a limit of the organization can make it differ from the choice. `auto` is whether auto mode was on while Claude worked on a step: false when it was chosen and Claude Code did not allow it, and null when it was not chosen or no step has started. With `direct` it is known from the first tool on.
- `usage` in `graph.get` has what only that prompt used, once it is over: the time that Claude `worked`, in milliseconds and without the time that it waited for the user, and for each of its `models` the tokens of `input`, `cacheRead`, `cacheWrite` and `output`, and the `cost` that Claude Code estimates, in dollars. Subagents are included. `cost` is null when Claude Code has no price for the model. `models` is empty when only the time is known. The whole is null when nothing is: for a prompt of the terminal, from the history, of version 0.5.0 or earlier, or that Claude never started.
- `parts` in `usage` says where that went: `plan` is what came before the first step, each `step` has its `stepId`, and `rest` is what came between steps, the final answer and what Claude Code did not explain. Each part has its `models`, as above, with `costs`: how much of `cost` is `input`, `cacheRead`, `cacheWrite` and `output`. Both are null when the prices of the model are not known. `subagents` is how much of the cost of the part is from subagents, or null. The costs of the parts add up to the ones of `models`. `parts` is empty for a prompt of version 0.8.0 or earlier. A `stepId` may be one of an earlier prompt that was picked up again.
- `usage.total` adds them up, without `parts`. `prompts` says how many are in `models`, and `missing` how many ended in that time and are not, without the ones that Claude never started or that came from the history.
- A prompt that is over can be continued when its `resumable` is true. It is false when Claude never started, so there is no conversation to go on with.
- Each request in `permissions` has the `input` of the tool. For edits, `edit` has the file, the `patch` that it would cause (null when that cannot be told) and `outOfScope`. `rules` has what Claude Code offers to save for the project, as it writes them: `Bash(npm test *)`. `always` in the answer says which of them to save. A rule that was not offered is refused, and the request goes on waiting. For an edit, `rules` is always empty. `beforeStep` is true when a tool of another MCP server asks because no step is active. Then `rules` has its name, and saving it says that the tool only reads.
- One prompt runs at a time. The others stay `queued`, in order, also while the checks run.
- `checks.set` has the command that checks the project after each prompt that changed files and ended as `done`. The engine forgets it when it ends and never reads it from the project, so send it after each `project.open`. It works before the project is enabled. `attempts` is how many times in a row the engine may send a failure to Claude by itself, and 0 is never.
- `checks` of a prompt in the graph has the last run: its `status`, `running`, `passed`, `failed`, `not_found`, `timed_out` or `stopped`, the `command`, the `exitCode`, and the end of the `output`, where `isCut` says that there was more. `filesChanged` means that Claude changed files after the prompt and before the command ended. The whole is null when the project was not checked after that prompt.
- `checks.run` answers when the command started, and the result comes with `graph.changed`. It is refused while a prompt of the app or another check runs. `undo.apply` is refused while the checks run.
- `attempt` is null for a prompt that the user wrote. For one that the engine sent because the checks failed, it counts from 1.
- `prompt.cancel` answers at once. The prompt is over when its status is `interrupted`.
- `prompt.cancel` also closes a prompt of the terminal, for a terminal that ended without saying so. It does not stop Claude there, but takes its step away, so the hooks deny its next edit.

`decision` is one of:

```ts
| { kind: "approve"; stepIds: string[]; droppedCriteria: string[] }
| { kind: "request_changes"; feedback: string; notes: { stepId: string; text: string }[] }
| { kind: "reject" }
```

Steps that are not in `stepIds` become `skipped`. Approving a step requires the ones it depends on to be approved too, or done already; otherwise the engine answers with a `rule` error.

`request_changes` needs a `feedback`, which is about the whole plan, or a note on a step of it. Claude reads both as one text. In the graph, `asked` of the plan that was sent back has them apart, and `revised` of the next plan has what came of them:

```ts
type Asked = {
  feedback: string;
  notes: { ordinal: number; title: string; text: string; stepId: string | null }[];
};
type Revised = {
  asked: Asked;
  steps: { id: string; change: "new" | "changed" | "same" | null; parts: Part[] }[];
  gone: { ordinal: number; title: string }[];
};
```

Claude proposes every step again, with other ids. A step is the same one when only it has that title, that quote or that description in both plans. `change` is null when two could be the same, and `stepId` of a note is null when its step is not in the new plan.

### Undo

`undo.preview` says what would happen to each file:

```ts
type UndoPlan = {
  running: { id: string; number: number; source: "app" | "terminal" } | null;
  files: { file: string; action: Action; kept: Kept | null; conflict: Conflict | null }[];
  changeIds: string[];
  later: { promptNumber: number | null; step: { ordinal: number; title: string } | null; changeIds: string[] }[];
};
```

- `action` is `restore`, `delete`, `create` or `keep`. A file with `keep` has the reason in `kept` or in `conflict`.
- `kept` means that the file can never go back: the reasons of `skippedReason`, `outside` (of the project) and `link`. The others can go without it. `same` means that the file is already as it was.
- `conflict` stops all of them: `later` when other work of Claude changed the file since, and `edited` when somebody else did.
- `later` is that other work. To undo it too, ask for a preview with the ids of both.
- `running` is a prompt that is not over. Nothing can be undone until it is.
- Show the plan to the user, and send its `changeIds` to `undo.apply`. The engine checks everything again. If something is different by then it writes nothing and answers with a `rule` error, so ask for another preview.
- In `graph.get`, a change that went back has `undone: true` and keeps its content. So does a step of another prompt, when all its changes went back.

## Responses

```ts
| { id: number; ok: true; data: unknown }
| { id: number; ok: false; error: { code: ErrorCode; message: string } }
```

| `code`         | Meaning                                                                    |
| -------------- | -------------------------------------------------------------------------- |
| `bad_request`  | The message is not in this protocol                                        |
| `not_enabled`  | The project has no `.trama/` yet                                           |
| `already_open` | Another engine has the project open                                        |
| `rule`         | Trama refused the operation. The message can be shown to the user          |
| `internal`     | Anything else, such as a damaged database                                  |

A line that is not JSON, or has no `id`, cannot be answered. The engine logs it and goes on.

## Events

| `event`         | Fields               | When                                                              |
| --------------- | -------------------- | ----------------------------------------------------------------- |
| `graph.changed` | `promptId`           | Something in the prompt changed. Ask for it again with `graph.get` |
| `run.state`     | `promptId`, `status` | The status of the prompt changed                                  |
| `run.text`      | `promptId`, `delta`  | Claude wrote more of its answer                                   |
| `run.activity`  | `promptId`, `label`  | Claude started using a tool, such as `Editing src/login.ts`       |

`graph.changed` and `run.state` also cover prompts typed in the terminal. They arrive up to about 300 ms after the change. `run.text` and `run.activity` are not stored: the final text is in `answer`.

## Status of a prompt

```
queued → reading → awaiting_approval → running → done
```

A prompt can also end as `answered` (no code changed), `rejected`, `interrupted` or `failed`. When it ends, `finishedAt` is set. A `failed` prompt has a `failure` with a message and one of these codes:

| `code`              | Meaning                                                           |
| ------------------- | ----------------------------------------------------------------- |
| `claude_missing`    | Claude Code is not installed or not on the `PATH`                 |
| `logged_out`        | Claude Code is not signed in                                      |
| `usage_limit`       | The user's Claude plan reached its limit                          |
| `plugin_not_loaded` | The plugin, its server or its hooks did not start. Claude was stopped |
| `claude_error`      | Any other failure, with what Claude reported                      |

## Untrusted text

Prompts, answers, file names, diffs, labels and error messages may contain anything. The interface must show them as text, never as HTML.
