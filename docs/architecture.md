# Architecture

Trama has two parts that meet in one SQLite file, `.trama/local/trama.db`, inside the user's project.

- **Plugin** (`plugin/`, sources in `packages/plugin-src`): runs inside Claude Code. The MCP server receives the plan and waits for the user. The hooks block edits that have no approved step and record the ones that happen.
- **App**: the engine (`packages/engine`) is a Node process per open project. It starts Claude, writes the user's decisions and reports what changes. The window (`apps/desktop`) talks to it with the [protocol](protocol.md).

`packages/core` holds the schema, the rules and all the SQL. Plugin and engine bundle it. The user's decisions live apart, in `@trama/core/decisions`. The build of the plugin fails if that module, or `undo.ts` behind it, ends up in its bundle, so nothing Claude can call is able to approve or undo.

## How a prompt runs

1. The engine stores the prompt as `queued`. When its turn comes, it starts `claude -p` with `TRAMA_RUN_ID` set to the id of that prompt.
2. `SessionStart` registers the session (`hooks_seen_at`) and injects the rules and the `session_id`.
3. On `system/init`, the engine checks that the plugin loaded, its server did not fail and the hooks ran. If not, it stops Claude, because nothing would block an edit.
4. `UserPromptSubmit` finds the prompt through `TRAMA_RUN_ID`. Without it, the prompt came from the terminal and gets a new row.
5. Claude calls `plan_propose`. The server polls the database every second until another process decides.
6. `step_start` makes a step active. `PreToolUse` denies edits without one, allows edits in its scope and leaves the others to the user. Without one, a tool of another MCP server asks the user first.
7. `PostToolUse` records the change under the active step. `step_finish` closes the step.
8. `Stop` records what no tool explained and asks once to go on with unfinished steps.
9. The engine closes the prompts of the app, because it also knows how the process ended. In the terminal, `Stop` and `SessionEnd` do it.

A new prompt withdraws the active step, so an old approval never covers new work.

Every hook and tool call opens the database again and looks for `.trama/` from `CLAUDE_PROJECT_DIR` up. That is why `/trama:on` works without restarting the session: the server was already running, and finds the folder on its next call.

### How the engine notices changes

Hooks and server are other processes. Triggers in the database give each prompt a growing `touched` number whenever the prompt or anything that belongs to it changes. Every 300 ms the engine reads `PRAGMA data_version`. When it moved, the engine asks for the prompts touched since the last time and sends `graph.changed` for each one, plus `run.state` when the status is new.

### Where a change comes from

- **Edit, Write:** `PreToolUse` keeps the file as it was in `snapshots`, and `PostToolUse` compares.
- **Bash, and PowerShell on Windows:** the same with the files that `git status` lists and the current commit. A commit is not a change; a checkout is. Without git, changes made by shell commands go unnoticed. A file that git would check out with other line endings than it has on disk is compared as if it had the same.
- **Tools of other MCP servers:** as with Bash, so only what they change in the project. What they do anywhere else is not recorded and cannot be undone.
- **A Bash command that fails**, or a tool of an MCP server, has no `PostToolUse`. Its snapshot stays, and the next one or `Stop` records its changes under the step that was active at the time.
- **Anything else** shows up when `Stop` compares git with the start of the prompt. It is recorded without a step, and the user can assign it to one.

Two sessions in the same folder do not record each other's edits, but git cannot tell which of two shell commands that ran at the same moment changed a file.

Text is stored compressed. It is left out for binary files, files over 2 MB, sensitive names (`isSensitive` in `packages/core/src/contents.ts`), and past the first 200 files of one command. Permission requests hide the text of sensitive files too.

The permissions of the file are stored with its text, and whether it was a link.

**A file only counts as new when that is certain**, because undoing its change deletes it. When git does not answer in time, the hook fails and the next one records the change. A file that git cannot read from the commit, or that it ignored until now, is recorded without its text.

### How an undo works

`packages/core/src/undo.ts` puts files back as they were before the changes of a step, of one of its files, or outside the plan.

- **Only a file that is still as the change left it goes back.** If it is not, nothing of that undo is written. When later work of Claude is the reason, the user can undo both together.
- **All or none.** The files are written inside the transaction of the database. If one fails, the ones before it return to what they were.
- **Nothing is undone while a prompt runs**, also one from the terminal. A terminal that ended by force leaves its prompt open, so the user can close it from the app.
- **Some files stay:** the ones without stored text from before, the ones outside the project, also through a link, and what may be a link in a change recorded by version 0.2.0 or earlier, which did not store that. The user sees them, with the reason, before confirming.
- **An undo is one more row in `changes`**, with the session `undo` and no prompt. That is how the next change of the file starts from the right text. The changes that went back get `undone_at` and keep their diffs.
- **Claude hears about it** at the next prompt of the conversation, through `UserPromptSubmit`, with the files of each step. `changes.undo_delivered_at` says that it was told.
- **A step whose changes all went back** cannot be a dependency of a new plan.
- **Permissions:** only the right to execute goes back, and only when the change touched it. A file that is created again gets all of them.
- **Not undone:** commits and the index of git, empty folders that are left, and the line endings of a file that a shell command deleted when git had not seen it change. That one returns as git would check it out.

### How a project is checked

When a prompt that changed files ends as `done`, the engine runs one command of the user, such as `pnpm test`, and keeps how it ended (`#check` in `packages/engine/src/engine.ts`, `command.ts` and `checks.ts` in the core).

- **The command never comes from the project.** It is in the settings of the page, by folder, and the page sends it to each engine that starts (`checks.set`). The engine keeps it in memory only. `.trama/config.json` and the database are not places for it: both can come with a repository.
- **Nobody asks for permission**, because the user wrote the command, and the dialog says so. Claude cannot reach it.
- **No prompt starts meanwhile**, and nothing is undone, so the files stay as the prompt left them. What the command writes does not belong to that prompt, which is over, nor to the next one of the app, which starts after it.
- **The shell of the system runs it:** `sh`, or `cmd` on Windows, with the environment of the engine. In WSL and on macOS that is the one of the login shell. It has no input and no terminal.
- **It always ends.** At the limit, or with "Stop", the whole process group gets SIGTERM, and SIGKILL when the shell is gone or after 5 s. On Windows `taskkill` ends the tree. A process that leaves its group on purpose is not found, and neither is one that is left on Windows by a command that ended by itself.
- **A program that does not exist** is `not_found` when the shell says so, with exit code 127. On Windows `cmd` ends with 1, as a test that fails does, so it is `failed` there, with the message of `cmd`.
- **The result** is an `events` row of kind `prompt.checked`, for the reason below. A new run takes its place. The last 32,000 characters of the output stay, without colours. A run that was cut off with the engine counts as stopped.
- **The output stays out of the history**, because it may have secrets. The message that asks for a fix has it between two marks, `<checks-output>`, and `withoutOutput` in `fix.ts` takes it out of the text of the prompt that goes to `.trama/history`. A plugin of an earlier version in the terminal does not know the marks.
- **"Ask Claude to fix it"** puts that message in the reply box. With "Send failures to Claude by itself", which is off at first, the engine sends the same text as a reply with the model of the prompt. The plan of the fix waits for the user, unless the prompt was sent to start right away.
- **The attempts** are in `prompt.attempt`, and count from the last prompt that the user wrote. Nothing is sent after a run that the user started, was stopped or reached the limit, when the user already has another prompt in the queue, or when other files changed. A plan that is rejected or a prompt that is cancelled is not checked, so it ends there.
- **A prompt of the terminal** is checked too, while the app has the project open. If Claude is working in the app, that waits, and only the last one is checked. Trama cannot hold a terminal back, so the result says when Claude changed files before the command ended. Nothing is sent to that conversation. What the command writes while another prompt of a terminal runs may show up outside the plan of that one, because git cannot tell them apart.

### Rules the specification leaves open

- **`queued`** is an extra prompt status, for the visible queue.
- **`snapshots`** is an extra table, described above. `plans.delivered_at` and `prompts.touched` are extra columns.
- **One plan at a time** can wait for the user in each prompt.
- **After a rejection**, new proposals for that prompt are refused, unless the user had already approved other steps.
- **Every step needs a criterion**, also a constraint, or it would end as `done` with nothing checked. `plan_propose` refuses the plan and names the step. An approved step may still have none: the user can drop criteria in the approval, and plans from before this rule, stored or in the history, open and run as they are.
- **A criterion that was not met** makes the step `failed`. Claude can start it again.
- **Constraints** authorise no edits and hold no step back. They close with `step_finish`, like the others.
- **Scope:** a folder name covers what is inside it, and an empty scope is the whole project. Absolute paths, `..` and negated patterns are refused.
- **What the user asked to change** is one text in `plans.feedback`, which Claude reads, with the number and the title of each step that has a note. An `events` row of kind `plan.asked` keeps each note with the id of its step, for the app. It needed no migration, so version 0.4.0 still opens the project and shows the text.
- **The list of models** comes from Claude Code, so that a new version needs no new Trama. The engine starts `claude -p` with `--input-format stream-json`, sends the `initialize` request of the [Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript) and reads `models` from the answer (`packages/engine/src/models.ts`). No prompt is sent, so it uses nothing of the plan, and hooks, MCP servers and the storage of the session are off. Without an answer, the app offers the aliases, without versions.
- **The model and the effort level** of a prompt are `events` too, for the same reason: `prompt.chosen` when the app sends it, and `prompt.ran` from the input of `PreToolUse` and `Stop`, only when it is different from the last one. What a subagent runs with is left out. The first message of `claude` has no level, so the app shows none before a prompt runs, and never works it out from the settings of the user.
- **What a prompt used** is an `events` row of kind `prompt.used`, for the same reason. The engine writes it at the end of a run, from the `modelUsage` of the last `result` message, because `usage` leaves out the subagents. It says nothing rather than something wrong:
  - Claude Code counts the whole conversation, so the row keeps that count too, and a prompt has the difference to the one before it in the same session. When a count is lower than before, it started again, as after `/clear`, and is taken as it is.
  - After a prompt of the terminal, or of version 0.5.0 or earlier, nobody knows how much of the count is from there. That prompt only has its time, and the next one is known again. A session that was also continued in a terminal without the plugin cannot be told apart, and its use goes to the next prompt of the app.
  - A run that was killed has no `result`. Claude Code did not save its count either, so it is not in the next one. On Windows that is every cancellation, because there Claude cannot be asked to stop.
  - Before Claude Code 2.1.277, each run counted from zero. The engine reads the version from the first message.
  - The time is the one of the run, without the waits for a plan or for a permission.
- **The cost of each step** is in the same row (`packages/engine/src/meter.ts` and `packages/core/src/costs.ts`). Measured on 2027-01-01 with 2.1.358:
  - The meter follows the answers of the API in the stream, and the results of `step_start` and `step_finish`. The answer that starts a step is still before it, and the one that finishes it is its last one. A call that the rules refused changes nothing. A subagent belongs to where it was called, also when it works in the background.
  - An `assistant` message is repeated for each block, with the same id. Its output is only the beginning, and the whole is in the `message_delta` after it.
  - Subagents have no `message_delta`, and their last answer has no message: its use is in the `tool_use_result` of the `Agent` call. The output that is still missing in the total of the model goes to the answers without an end, in equal parts. Anything else that is missing goes to the rest, such as the last answer of a subagent in the background.
  - Claude Code says one cost for each model. It is divided by the **relative** prices of the [documentation](https://platform.claude.com/docs/en/about-claude/pricing), so the parts always add up to it, and a new price for a model changes nothing here. A new model has to be added to `CACHE_READ`, because that price is the one that varies. Until then its steps show tokens and no cost. Fees that are not for tokens, such as searches on the web, are spread over them, and a `modelPricing` of the user with other proportions is not followed.
- **The images of a prompt** are files in `.trama/local/images/<prompt>/`, which git ignores and the history never has. Their types are an `events` row of kind `prompt.images`, for the same reason. The engine reads them when the turn of the prompt comes. Then the prompt goes to `claude` as one message of `--input-format stream-json`, with the images before the text, and stdin closes. Without images nothing changed: the text goes alone. Measured with the real Claude: `UserPromptSubmit` gets exactly the text of the user, so the quotes of the steps still match, and a later reply still sees the images. The path of a file in the text would not do, because Claude asks for permission to read it. Nothing in an image counts as an approval: the hooks only listen to the app.
- **Auto mode** is a choice of the user, "Commands: Auto" in the prompt box, kept in `prompt.chosen`. Without it, every command asks. A run starts in `manual`, unless its plans start right away. When Claude starts the first approved step, `PreToolUse` gives no decision for `step_start`, Claude Code fires `PermissionRequest`, and the answer allows it with `setMode: auto` for the session. So a command before the approval still asks, and Claude cannot turn it on. In auto mode nothing asks when a hook is silent, so the hooks do more:
  - Edits and commands are denied when the engine is gone or the prompt is closed.
  - `prompt.auto` keeps whether auto mode was on while a step was active. False means that Claude Code did not allow it, for example for the model or by a rule of the organization. Then it goes on asking, and the app says so.
  - `bypassPermissions` is never offered.
- **A plan that starts right away** is a choice of the user too, "Plan: Start right away" in the prompt box, `direct` in `prompt.chosen`. "Review first" is the default.
  - **The engine approves**, with `startDirectPlan` of `@trama/core/decisions`, before it answers a request or tells the app what changed, so that the page does not show that plan as waiting. It is the plan of any prompt of the app with that choice, also one that Claude proposes later. The hooks and the MCP server cannot reach it, and nothing that Claude can call writes the choice. A prompt of the terminal has none, so its plans wait.
  - **Claude is told the truth:** that nobody reviewed the plan, and not to say that the user approved it (`nextFor` in `next.ts`).
  - **The run starts with `--permission-mode auto`**, so commands before the plan do not ask either. What they change shows up outside the plan. Measured on 2026-12-27 with 2.1.358: with a model without auto mode, Claude Code starts in `default` by itself and `PermissionRequest` is called, so Trama asks about commands and about edits outside the scope as before.
  - **An edit still needs an active step.** Outside its scope the hook is silent, the change is marked, and Claude Code goes on checking its own protected files. A file outside the project or with a sensitive name still asks, and so do the tools of other MCP servers without a step.
  - **When the plugin does not load**, the engine stops the run after `system/init`. In auto mode an edit could go through in those moments, up to 3 s, where the manual mode would have denied it.
  - **The message that sends a failure of the checks** keeps the choice of the prompt that failed.
- **An edit outside the scope** waits for the user inside `PreToolUse` in every run of the app whose plan was reviewed, and without an answer it is denied. A silent hook is not enough: in auto mode, or with a saved rule such as `Edit`, Claude Code would let the edit through. So the copy of the plugin of a run gives `PreToolUse` 30 minutes and `onFailure: "block"`.
- **Tools of other MCP servers** may change something that no plan explains, so without an active step the user decides on each call, also with a saved rule and in auto mode.
  - **What only reads is a choice of the user, by tool or by server.** A hook cannot tell. Measured on 2026-12-26 with 2.1.358, with a server that marks one of its two tools with `readOnlyHint`: the input of `PreToolUse` and `PermissionRequest` is the same for both, with the name of the tool, its input, and the name and source of the server. The hint would come from the server anyway, and Trama does not guess from the name of a tool.
  - **The choice is in `.trama/local/config.json`**, in `readOnlyTools`: names such as `mcp__github__get_issue`, or `mcp__github__*` for a whole server. "It only reads…" in the app adds one tool, and the user may edit the file. It is not in `.trama/config.json`, because anyone who can commit could write there that a tool needs no plan. A file that cannot be read counts as empty, and Trama does not write over it.
  - **A tool in that list runs without a question**, before the plan and during it. Its files are not compared, so one that writes after all shows up when `Stop` compares git, outside the plan.
  - **In the app** the hook waits inside `PreToolUse`, as for an edit outside the scope, and without an answer the tool is denied. `beforeStep` in the request tells the card why it asks.
  - **In the terminal** the hook answers `"ask"`, which wins over a saved rule. In `claude -p` that is a denial.
  - **With an active step** the hook only compares the files, and Claude Code decides as always. A scope says nothing about a tool of an MCP server: a file outside it is marked after the fact.
  - **A call with a path in `.trama`** among its values is denied, whatever the user chose. A text that mentions the folder is not a path.
  - **The time of the hooks**, measured on Linux before and after each call: 85 and 90 ms in a project without Trama, 180 and 140 ms in a small one, and 370 and 220 ms in a repository with 50,000 files.
- **"Always allow…"** saves the rules that Claude Code itself suggests, in `permission_suggestions` of `PermissionRequest`. The hook keeps their text in an `events` row of kind `permission.rules`, the app answers with the ones that the user left on, in `permission.always`, and the hook returns its own copy of them in `updatedPermissions`. Claude Code writes `.claude/settings.local.json`, which the terminal reads too. Trama never writes that file, and offers nothing when:
  - there is no suggestion, for example for a loop of the shell;
  - one of them is not a rule for the project, such as `setMode`, `addDirectories` or a rule of the session: the others would not stop the question;
  - one of them is for edits, which need a step.
- **Failures** of a run are `events` of kind `prompt.failed`. Failures of a hook are `hook.failed`.

### When the engine dies

Closing the app, or an unexpected error in the engine, stops Claude first: SIGINT, then the whole process group after 5 s. If the engine is killed, Claude goes on: measured, it was still running 8 s later. The next start marks that prompt as `interrupted` and withdraws its step. From then on the hooks deny its edits and permission requests, and the server refuses its plans and steps. Until then it can only go on with steps that were already approved.

## The window

```
React page  ──invoke──►  Rust  ──stdin──►  engine (one per open project)
            ◄─Channel──        ◄─stdout─
```

- **Rust** (`src-tauri`) starts the engines, passes lines on and opens the folder dialog. It refuses operations that are not in the protocol and does not read anything else.
- **The page** has no access to files, shell or network: the content security policy allows only its own files and the calls to Rust. Only styles may be inline, because the code editor writes its own. They are in `style-src-elem` and `style-src-attr`: Tauri adds hashes to `style-src`, and with those a browser ignores `'unsafe-inline'`. `src/lib/tauri.ts` is the only file that calls Tauri, and the linter enforces it.
- **`Controller`** has every action of the user, and **`Project`** follows one engine. Both are plain classes with a store, so the tests run them against the real engine without a window.
- **Engines stay alive** when the user moves to another project, so its run goes on. An engine ends when its stdin closes, which also happens if the app crashes.
- **Closing a project** closes the stdin of its engine (`engine_stop`), after a question when that stops a prompt of the app. Opening it again waits until the old engine is gone, because two would want the same database. The letters of the title bar are the open projects, up to four, and each keeps its colour (`open` in `src/lib/settings.ts`). A closed one stays in the list of the prompt box, still trusted.
- **After the page reloads**, Rust hands it the engine that is already running.
- **Every shortcut is in one list** (`src/app/shortcuts.ts`): the page listens to it, and the menus, the hints and the window of `Ctrl+/` show it, so they cannot disagree. What counts is the character that the keyboard writes, and not where the key is, so `/` works on a Brazilian keyboard and also where it needs Shift. The page keeps these keys from the browser under it, also while a dialog is open, or `Ctrl+P` would print.
- **A folder is opened only after the user says they trust it.** `claude -p` runs the hooks and MCP servers of a project without asking. The page remembers the answer, the drafts, the model, the effort level, who decides on commands and the recent and open projects in its local storage.
- **In a normal browser**, `src/demo` takes the place of Tauri and the engine and speaks the same protocol. `?demo=` opens each situation: `empty`, `new`, `loading`, `missing`, `logged_out`, `already_open`, `stopped`, `no_node`, `running`, `direct`, `permission`, `tool`, `done`, `large`, `update`, `old_plugin`.
- **The page freezes `Object.prototype` itself**, in `main.tsx`, after its libraries load. `freezePrototype` of Tauri does it before, and the graph library cannot start then. That only fails in the packaged app, so the page does the same everywhere. `src/lib/prototype.ts` also lets an object have its own `toString` or `constructor` by assignment, which the code editor does and a frozen prototype refuses.
- **Notifications** go through a command of Rust, only when the window does not have the focus: when a plan or a permission waits, and when a prompt ends, also one from the terminal. A prompt that the user stopped, or that came from the history, sends none (`src/app/news.ts`). A click on one brings the window back.
- **"Open in editor"** starts the editor that the user chose, never the default program of the system: the names of the files come from Claude, and Windows runs a `.bat` or a `.js` that is opened. `src/lib/editors.ts` has the editors and their options, taken from the documentation of each one. `src-tauri/src/editor.rs` finds the program and starts it without a shell, with the full path of the file as an argument. It refuses a `.cmd`, which `cmd.exe` would read, and a file that is outside the project after links are followed.
- **Files of a project in WSL** open on Windows by their `\\wsl.localhost\` path, which every editor accepts. Windows cannot follow the links inside a distribution, so a file behind one counts as missing.

### Updates

- **Rust looks for them, downloads and installs** (`src-tauri/src/update.rs`), with the [updater of Tauri](https://v2.tauri.app/plugin/updater/). The page only says when, so it still has no network. It reads `latest.json`, which the release publishes beside the installers, and nothing of the computer goes with the question.
- **A package counts only with a signature of the key in `tauri.conf.json`.** The signature also has the version, and Rust refuses an old package that is offered as a new one. When it refuses, the installed version stays as it is.
- **The window comes only when the user opens it.** The download starts with **Update**. If the user closes the window meanwhile, nothing is installed until they come back.
- **A prompt that is running stops only after a question.** Then Rust ends every engine and waits for them, as when a project is closed, and only then installs. Two engines would want the same database, and Windows does not replace a program that is running. If the installation fails, the page starts the engine again.
- **`.deb` and `.rpm` belong to the system**, which asks for a password, so the window only has a link. The same goes for an app that did not come from one of the installers.
- **The plugin of the terminal** is another copy, which the app does not touch. The engine reads its version with `claude plugin list --json` (`plugin.installed`), and the Prompt tab says when it is older.
- **`scripts/update-manifest.ts`** writes `latest.json` in the job that publishes, after it checks every signature as the apps do. **`scripts/check-update.ts`** builds an old Trama, offers it three packages that it must refuse and the right one, and sees that the new version opens with the same project. The release runs it on every system.

### The code

- **The engine lists and reads the files** (`files.list` and `file.read`), without what git ignores. It refuses what is outside the project after links are followed, and `.trama`. Sensitive, binary and large files have a reason and no text, as in the diffs.
- **The tab only reads.** An edit in Trama would need saving, a way out when Claude writes the same file, and a way to tell it from the work of a step. "Open in editor" goes to the line on screen.
- **Monaco loads when the tab first shows a file, or with the first diff**, and weighs more than the rest of the page. `src/features/code/monaco.ts` is the only file that knows it, and leaves out what completes, checks or changes code. What is left needs no worker.
- **The files are read again** when Claude changes one, after an undo, with Refresh and when the window gets the focus (`filesVersion` in `src/app/project.ts`). Only the lines that are different change (`lines.ts`), and the line at the top of the window stays where it is.
- **Who wrote a line** comes from the text before and after each recorded change (`authors.ts` in the core). The lines that stay the same from one text to the next keep their author. What was undone is left out, and so is the undo. A line without a certain author has no mark: a text may be missing, or a tool may still be at work. After a second of comparing it gives up, because the engine does nothing else meanwhile.
- **The lines that came from nowhere are "You"**, but Trama only knows that no recorded prompt wrote them. They may also come from a pull or from another program, and the panel says "Outside Trama".
- **Monaco takes the names of classes for the marks, and no text**, so each label, such as "S5", gets a rule of its own in a style element.
- **The search gives the keyboard to the code of the file that was chosen**, so that the arrows and `Ctrl+F` work there. Escape gives it back to where it was. Someone may still hold Enter down when the code appears, so a repeated Enter chooses nothing and opens no comment.
- **Only the lines of the explorer that are on screen exist.** The tree itself has the focus and names the active line, so it is one stop of the keyboard.
- **The colours come from the tokens**, by the table in `colours.ts`, and are read again when the theme of the user changes. The colours of Monaco itself stay out, because no theme would change them. The build writes `#ffffff` as `#fff`, which Monaco refuses, so each one goes through a canvas first.

### The diffs

- **The text appears at once, and its looks come after.** First the words that changed (`words.ts`), then the colours of the language (`looks.ts`), both in slices of 8 ms. The first diff also loads Monaco: about 0.2 s, and twice that on a computer four times slower. With 10,000 lines the colours come in 0.3 to 0.6 s.
- **The colours come from the whole text** before and after the change, because a part of a file does not say what it is in the middle of. A line of the diff that is not the one of the file stays plain.
- **A permission has only the patch, so there only the words stand out.** A wrong colour could make code look like a comment, in the place where the user decides.
- **React draws the parts as text.** `monaco.editor.colorize` returns HTML, and `monaco.editor.tokenize` reads the whole file at once, so `monaco.ts` takes the reader of the language from inside Monaco. `test/diff.test.tsx` runs the real one, for when its version changes.
- **Monaco takes its services only once**, before the first thing that it is asked to do. That may be a diff, so `monaco.ts` gives them when it loads.
- **The code in a changed line has its own colours** (`--change-*`), as light as it takes to read them on the green and on the red. `theme.ts` computes them for each theme, and `theme.test.ts` measures them.
- **A line is compared with the one that it replaced** when half of it is the same. Otherwise all of it is new, and no word stands out.
- **Limits:** a line longer than 2,000 characters and what comes after line 20,000 have no colours. "Show more" draws 2,000 lines, which takes as long as 4,000 plain ones.
- **JSON has no colours**, here and in the Code tab: Monaco only has them together with the part that checks the file.

### Comments on lines

A click on the number of a line, or Enter on it, opens a box under the line, in a diff and in the Code tab. A drag, or Shift with the arrows, takes more lines.

- **They are the text of a prompt.** `messageOf` in `src/lib/comments.ts` puts the reply first and then each comment, with its file, its lines and their code. There is no new request to the engine and no tool of the plugin. With the history on, that code goes to `.trama/history` with the prompt.
- **Saved by project and prompt**, in the settings of the page (`comments`), on each letter. An empty box is not a comment: it goes away with the focus, or when the app starts.
- **The lines move.** A comment keeps their text, and `locate` looks for it in the file: first where it was, and then in any other place, if there is only one. Otherwise the comment is "outdated", and the message says that the file changed. When the user does not know yet, Go opens the list and sends nothing. The next Go sends.
- **Both sides of a diff.** A removed line is of the file before that change, so it is never looked for, and the message says "of an older version, before a change of P12". A choice with rows of both sides takes the new one (`src/features/detail/pick.ts`).
- **Without a conversation to continue**, as with a prompt from the history, the comments go to the prompt box, after what is already there.
- **In Monaco**, a view zone makes the room between two lines, but the layers of the editor cover it and no click gets there. The box is a widget above them, which follows the zone (`hold` in `monaco.ts`), and React draws in it.
- **In a diff**, the numbers are buttons and one stop of the Tab key. What the user writes draws only the box again, and `useFitHeight` does not measure it while the text still fits: each measure lays out the whole table.

### Images in a prompt

- **Two places keep them.** Until they are sent, they belong to the page (`src/app/images.ts`): those of the prompt box in IndexedDB, by project, because the settings have no room for them, and those of a reply in memory, like its text. Then they belong to the prompt.
- **The page makes them ready** (`src/lib/images.ts`). A PNG, JPEG, GIF or WebP goes as it is, up to 2 MB and 2,576 pixels, which is what Claude sees of an image. A larger one becomes a smaller PNG, or a JPEG if that is too heavy, and so does another format that the system can open. A prompt with 10 of them stays under the 32 MB of a request.
- **A paste on Linux does not say that it brings an image.** In WebKitGTK the event is empty, but `navigator.clipboard.read()` finds the image, without a question to the user. It does not find a file that was copied in a file manager, so the message says to drop it.
- **Text wins** when the clipboard has both, as with cells of a sheet, except when the text is only the name of the file, as the Finder does.
- **A file is dropped in two ways.** On Windows and macOS `dragDropEnabled` is false, or Tauri would keep the files. On Linux it is the other way around: WebKitGTK does not give them to the page ([bug 323277](https://bugs.webkit.org/show_bug.cgi?id=323277), seen in 2.52.6), so there Tauri takes them. `src-tauri/src/drops.rs` tells the page their names and gives the bytes only of what the user dropped, never by a path. `src/lib/drops.ts` makes the event that the page should have had. When WebKit is fixed, both files and `tauri.linux.conf.json` can go.
- **What falls beside a box is refused** (`useStrayDrops`), a link too. The window would open it in the place of the app: seen on Linux with a picture.
- **The format comes from the bytes.** A WebP that is called `.png` is common, and Claude refuses a message whose image is not what it says.
- **`blob:` is allowed only in `img-src`.** The page shows the bytes that it has, and no address of a file or of the network.
- **The box that asks for changes in a plan takes no images.** That answer reaches Claude as the text of a tool.

### The graph

```
PromptGraph  ──flow.ts──►  nodes and lines  ──layout.ts──►  positions  ──►  React Flow
```

- **Nodes have a fixed size.** Nothing has to be measured, and a change of status never moves a node.
- **Nodes that have a place keep it.** Dagre places the first ones. A new one goes where dagre would put it in relation to the node it depends on, and then down until it covers nothing.
- **The page moves the view only twice by itself**: when the graph opens and when the first steps arrive, and not if the user already moved it. Opening a step from somewhere else brings it into sight with the same zoom.
- **Positions are saved by prompt** once the user drags a node. "Restore the layout" forgets them.
- **Objects are reused when they say the same** (`reuse` in `flow.ts`), so an update draws only the nodes that changed.
- **The choice of steps is a rule of the page** (`features/plan/review.ts`), because the user has to see what leaves with what. The core checks the result again.
- **A revised plan is compared with the one before it** (`revision.ts` in the core). The steps are paired by title, then by quote and then by description, and only when nothing else has the same one: a wrong pair would say that Claude followed a note that it did not. The plugin asks Claude to keep the title of a step that stays.
- **Notes that were not sent hold the approval back.** The bar asks what to do with them, also after `Ctrl+Enter`, and a second `Ctrl+Enter` is not an answer.
- **Nothing from Claude or from the project is HTML.** Answers go through a Markdown parser without HTML, and links do not lead anywhere. Diffs and commands show the characters that would hide or reorder text.

### The icons

`apps/desktop/src-tauri/icons` has two drawings. `icon.svg` has six threads, and `icon-small.svg` has four thicker ones that stay legible up to 32 px. `src/ui/Mark.tsx` draws the threads of `icon.svg` too.

They have no background, so each one is only threads on whatever is behind it. The threads fill 95% of the drawing, and 80% on macOS.

- **Windows:** `icon.ico`, for the app and for both ends of the `setup.exe`.
- **macOS:** `icon.icns`, which leaves the margin that the Dock expects.
- **Linux:** the PNGs. The ones up to 256 px are the images inside `icon.ico`.

Do not run `tauri icon` on `icon.svg` over this folder: it makes every size from one drawing, without the small one and without the margin. To draw a size again, run it with `--png <size>` and `-o` for another folder.

### The panels at the sides

The history, the files, "Why this file changed" and the detail have an edge that changes their width (`src/app/SidePanel.tsx`). A double click on it, or Enter, brings the first width back. The limits are in `src/lib/panels.ts`.

- **The rest of the row comes first.** Each panel leaves a fixed room to it, so in the smallest window a panel may get less than the user chose. The browser applies that limit with `min()` in CSS, and the choice stays in the settings for when there is room again.
- **A drag changes a variable of CSS** on the panel, without React. The width is saved when the pointer is released, also outside the window.
- **"Why this file changed" goes under the code** when there is little room, and then it has no edge.

### The theme

"Theme…" in the menu of the title bar opens an editor with one to three colours, their intensity and grain. `src/lib/theme.ts` turns that into values for the tokens of `tokens.css`, and `src/app/theme.ts` writes them on the root element.

- **Without a theme nothing is written**, so the window is the one of `tokens.css`, pixel by pixel.
- **The look without a theme is the pink swatch at 60% of intensity**, so that is what the editor shows after "Reset". Below it the colours are muted, and above it they get vivid. The surfaces were measured at 0%, 60% and 100% on pictures of the reference, and the values between them are worked out.
- **The colours go from top to bottom of the frame and of the page**, the only two surfaces with a gradient. The first colour also gives a hint to the lines, the grey texts and the main button.
- **The cards stay neutral, and what carries meaning never changes**: the colours of the kinds and of the states, the white text and the mark.
- **Text stays readable by construction.** No surface gets lighter than a limit, and the grey texts get lighter until they have enough contrast. The frame gets much lighter than the page, so what is on it has its own greys (`on-frame` in `index.css`). The test measures every swatch and the whole pad.
- **A drag changes the tokens and does not draw the components again.** What is on screen is in `controller.theme`, apart from the rest of the state, and is saved when the user stops for 0.2 s.
- **Grain is a file**, `src/styles/grain.png`, because the content policy has no `data:`. `scripts/draw-grain.mjs` draws it. A background image has no opacity of its own, so the gradient is drawn again over the texture, more or less transparent.
- **The window starts hidden**, and the page shows it after it has its colours. If the page fails, Rust shows it 3 s after it loads.

## Where the engine runs

The engine always runs in the same system as the project, and so do Claude and the database.

| Project                            | Node                                    | How Rust starts the engine                              |
| ---------------------------------- | --------------------------------------- | ------------------------------------------------------- |
| On this computer                   | `trama-node`, which comes with the app  | Directly on Windows, and through `login.sh` elsewhere   |
| `\\wsl.localhost\…` or `\\wsl$\…` | The one in the distribution, 22.13+     | `wsl.exe --exec /bin/sh`, with `login.sh` and `wsl.sh`  |

- **`login.sh` loads the environment of a terminal.** An app that starts from an icon has a short `PATH`, and so has a command that starts through `wsl.exe`. The script asks the user's own shell for its variables, and only believes what is between two marks, because startup files may print anything. The shell is interactive, because nvm is set up in files that only an interactive shell reads. If it does not answer in 10 s, the environment stays as it was.
- **Paths are arguments, never part of a script.** A folder called `$(touch x)` is just a folder.
- **Exit codes 41 and 42** of `wsl.sh` mean that Node is missing or too old. Rust passes them on as `problem`, and the page shows the command that installs it.
- **Closing the app closes stdin**, also through `wsl.exe`, so the engine in the distribution stops Claude as usual.
- **`scripts/prepare-sidecar.mjs`** downloads the official Node of a fixed version and checks its hash. It tries again when the server is busy. Tauri runs it before each build.
- **`apps/desktop/resources.ts`** builds the engine, the page and `THIRD_PARTY_LICENSES.txt`, with the license of everything inside the app. The list comes from what the bundlers put in the files and from the crates of the program for that system. A library without a license text stops the build: some leave it only in their repository, and `scripts/licenses` has a copy of those. The plugin has its own `THIRD_PARTY_LICENSES.txt`, because it is also installed without the app.

**Each run uses its own copy of the plugin**, in the temporary folder, in which `node` is replaced by the Node of the engine. Without that, hooks could not start on a computer without Node, and nothing would block an edit. It is also faster in WSL, because the original is on a Windows disk. The copy goes away with the run. The published plugin still calls `node`, so in the terminal it needs one.

**`findClaude`** (`packages/engine/src/find.ts`) looks in the `PATH` and in the folder of the official installer. On Windows, npm only puts a script in the `PATH`, so it looks for the program that the script starts. In WSL it ignores the Windows folders in the `PATH`: that Claude Code would see another file system.

**On Windows there is no SIGINT.** Cancelling ends Claude by force, with everything it started. No hook runs then, so the engine records what a tool had changed when it was cut off. Elsewhere `SessionEnd` does it.

## The history in the repository

`packages/core/src/history.ts` writes one `.trama/history/<id>.json` for each prompt that ended, and reads the ones that are not in the database when a project opens. Engine and hooks both write, so prompts from the terminal are there too.

- **In the file:** the text of the prompt, its plans with steps, dependencies, scopes, criteria and states, and for each step the files with lines added and removed.
- **An undo** writes the file again, with `undone: true` in each change that went back. Versions that do not know the mark read the rest.
- **Not in the file:** code, patches, answers, command output, the evidence of the criteria, the summary of a plan and what the user asked to change. The descriptions of the steps are there, and Claude writes them.
- **Turning it off** applies to new prompts, and the ones that ended while it was off do not go in later. A `config.json` that cannot be read counts as off.
- **Nothing in a file authorises an edit.** Anyone who can commit could write "approved" in one. Steps that were imported cannot start, whatever they say, and new plans can only depend on the ones that are done.
- **A file that cannot be read is skipped**, and the engine logs why. The rest is imported.
- **Prompts are in the order of their ids**, which begin with the time. Two clones may both have a P7: the one that arrives keeps its number when it is free, and gets the next one otherwise.

## Releases

`pnpm bump <version>` writes one version in every manifest and rebuilds the plugin, which has it inside. Claude Code only updates the plugin when its version changes, and it installs from `main`, so the commit of a new version is also the release of the plugin.

A tag `v*` starts `release.yml`: the whole CI, the installers of each system, and at the end the release. When one system fails, nothing is published. Started by hand, it does the same without publishing.

- **`check-package.mjs` runs what is inside the installer**, on the system that made it: the engine opens a project and creates its database, and a hook answers. It does not open the window.
- **`check-update.ts` updates an old Trama to the new packages** on each system, before they are published. On Windows and macOS it installs the app for real, so it only runs there in the CI. The right package is only offered after the script saw the old app at work.
- **The updates need the private key** of the public one in `tauri.conf.json`. Only `tauri.release.conf.json` asks for signatures, so that anybody can build Trama without it. The first job stops the release when the secret is missing.
- **Linux packages come from Ubuntu 24.04.** They need the glibc of the system that builds them, or a later one.
- **macOS builds have an ad-hoc signature**, because an app from the internet without any signature counts as damaged on Apple Silicon. The hardened runtime is off: Tauri turns it on for every program in the app, and Node cannot run its compiled code under it without extra entitlements. Only notarization needs it.
- **macOS 13.5 is the oldest version**, because of Node 24.

## The test of the window

`pnpm window` (`scripts/check-window.ts`) builds the app and uses it in WebView2 or WebKitGTK: it opens a project, sends a prompt, approves the plan, waits for the steps, reads a file with its marks, undoes a step and closes the project. The CI does it for each pull request, on Windows and Ubuntu. Claude is `fake-claude.ts`, and the rest is real.

- **It fails with any error of the page**, also when everything seems to work: an error in the console, a file that does not load, or something that the content policy refuses.
- **Nothing for tests is in the program that is shipped.** The one that is tested has the same code and policy, and a configuration that adds two files. `apps/desktop/test/window/watch.js` is the first script of the page, and keeps its errors. An `engine.mjs` starts the real one with `--claude`, so it never finds the Claude Code of the user.
- **It has its own data.** The identifier of the app is another one, so the projects and settings of an installed Trama stay as they are.
- **The driver is the one of each system**, `WebKitWebDriver` or Microsoft Edge WebDriver, and `scripts/webdriver.ts` speaks to it. `tauri-driver` would only pass the same requests on, and has to be compiled. The usual way of `@wdio/tauri-service` needs a server inside the app.
- **On Windows the driver has to have the version of WebView2**, which updates itself, so the script downloads the right one from Microsoft. The app opens the port for it with `additionalBrowserArgs`, which only that configuration has: since version 150, WebView2 ignores the variables of the driver in a process of an administrator, such as the ones of the CI.
- **It never waits for a number of seconds**, only for what appears, with a limit of 30 seconds.
- **A failure leaves** the picture of the window, its page, its errors and the log in `src-tauri/target/window-check/failure`. In the CI they are the artifact `window-<system>`.

Not covered: the dialog that asks for a folder, which no driver can click, so the project comes from the settings. Also macOS, where a driver needs a server inside the app, and WSL.

On its first run it found that Zod tries `new Function` when the page makes a schema, which the policy refused each time. `src/lib/no-eval.ts` turns that off. It has to run before any schema, and `strictExecutionOrder` in `vite.config.ts` keeps it first: without it, a chunk that the entry shares with another one runs earlier.

On 2026-12-26 it passed twenty times in a row on each of the two systems, on the runners of GitHub. Without `font-src` or `style-src-attr` in the policy, it failed.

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
- **Auto mode asks nobody by itself.** Measured on 2026-12-23 with 2.1.357. A silent `PreToolUse` lets an edit through. `"ask"` is a denial in `claude -p`, without a `PermissionRequest`, in the manual mode too. A `PreToolUse` that waits before it answers works. After three blocks in a row of the classifier, `PermissionRequest` is called again.
- **`updatedPermissions` with `setMode`** in the answer to a `PermissionRequest` changes the mode in the middle of a run. Where auto mode is not available, the answer counts and the mode stays `default`.
- **`claude -p` sends `permission_suggestions`**, and saves the `addRules` that come back in `updatedPermissions`. Measured on 2026-12-23 with 2.1.357: the same command did not ask again, in the same run or in the next one. The rule may allow much more than the command: `npm test` suggests `npm test *`. A command with several parts suggests one rule for each.
- **A `settings.local.json` that is tracked by git** does not count until the user trusts the folder, by opening `claude` there once. Until then a rule saved from the app changes nothing: the command goes on asking. Claude Code keeps the file out of git by itself, with a line in the global ignore file of the user.
- **`modelUsage` counts the whole conversation.** Measured on 2026-12-24 with 2.1.357. After `--resume` it has the earlier prompts, also those of another model. A run that ends with SIGINT has a `result` with its tokens, and one that ends with SIGKILL has none, and is missing from the next count too.
- **`onFailure` is ignored before 2.1.295**, and the hooks still load. Checked with 2.1.275.
- **Trama's tools are deferred.** Claude calls `ToolSearch` before the first one, which costs one extra step per session.
- **The bare `/on` is not a command**, because the skill has no `name` in its frontmatter. Do not add one: it would create a way to run the skill without the hook recognising it.
- **Background results arrive as prompts.** In the interactive terminal, `plan_propose` moves to the background after two minutes. When it ends, Claude Code fires `UserPromptSubmit` with a text that starts with `<task-notification>`. The input has no other field to tell it apart, so the hook skips that prefix. In `-p` the call stays in the foreground.
- **The stream has `tool_progress` heartbeats** every 30 s while a tool waits, useful to show that a run is alive.

### Known limit: a hook that cannot run does not block

`PreToolUse` denies an edit, or a tool of another MCP server, when Trama fails inside the hook, for example with a damaged database. It cannot do that when the process does not run at all, for example when `node` is not on the `PATH`. Measured with a missing script:

| Permission mode | `onFailure` | Edit                                 |
| --------------- | ----------- | ------------------------------------ |
| `manual`        | not set     | Goes to the normal permission prompt |
| `acceptEdits`   | not set     | **Goes through**                     |
| `acceptEdits`   | `"block"`   | Blocked                              |
| `auto`          | not set     | **Goes through**                     |
| `auto`          | `"block"`   | Blocked                              |

**Decision (2026-12-22):** `hooks.json` does not set `onFailure`. With `"block"`, a missing `node` would also stop edits in projects that do not use Trama, because the hook is what checks for `.trama/`, and the plugin must not interfere there. It would also need Claude Code 2.1.295 or later. The runs of the app have a copy of the plugin with `"block"`. So the gap only affects terminal users in `acceptEdits` and `auto` mode. The plugin's README says so.

## Phase 1 results

Measured on 2026-12-22 with the same setup, through the real engine. `pnpm simulate` repeats all but the last two. A whole prompt runs on Node 22.13.0 with the fake Claude.

| Scenario                                                       | Result                                                |
| -------------------------------------------------------------- | ----------------------------------------------------- |
| Submit, approve, finish                                        | `reading → awaiting_approval → running → done`        |
| Approve one of two steps                                       | Only that step is done, and the other is not proposed again |
| Question, then `resume` in the same conversation               | `answered`, and Claude remembers                      |
| Edit without a plan                                            | Denied                                                |
| Permission from the app                                        | Allowed and denied                                    |
| Bash command that fails after changing a file                  | The change belongs to the step                        |
| Cancel                                                         | `interrupted`, without force                          |
| Not signed in (separate `CLAUDE_CONFIG_DIR`)                   | `failed` with `logged_out`                            |
| Limit reached (local fake of the Messages API, status 429)     | `failed` with `usage_limit`                           |

The first version of the partial approval told Claude nothing about the steps the user left out. In one run a second plan arrived without the step the script wanted, most likely the skipped one again. Plans now list them in `left_out`, with the instruction not to propose them, and the five later runs had a single plan.

### More facts to build on

- **A Bash command that exits with an error fires `PostToolUseFailure`**, not `PostToolUse`.
- **`--resume` keeps the session id** and fires `SessionStart` again.
- **SIGINT produces a `result`** with `is_error: true`, `subtype: "error_during_execution"` and no text, and `SessionEnd` runs.
- **`claude auth status` prints JSON** with `loggedIn`. It also prints data of the account, which the engine does not read further.

### How the tests replace Claude

`packages/engine/test/fake-claude.ts` stands in for `claude -p`. It prints the same kind of stream and runs the real hooks and the real server from `plugin/`, so the engine tests cover everything except the model. CI runs them through `pnpm check`.

## Phase 2 results

Measured on 2026-12-22 on Ubuntu 26.04 in WSL2, with the real window on a virtual display (Xvfb and Openbox), driven by WebKitWebDriver and `xdotool`. These tools are not part of the repository.

| Question                                                             | Result                                          |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| Does the box have the focus when the app opens?                      | Yes: typing without a click reaches it          |
| Does a prompt reach the real Claude?                                 | Yes: folder dialog, trust, send, answer on screen |
| Does opening a project create files?                                 | No. Only sending the first prompt does          |
| Do `Ctrl+.`, reconnecting after the engine is killed, and reloading work? | Yes                                        |
| Does closing the window end the engine and Claude during a run?      | Yes, in about a second                          |
| Do moving, resizing, the minimum size, maximizing and minimizing work without a native frame? | Yes            |

The Prompt tab was measured against `docs/design/trama-visual.html` at 1280 × 820. The box, the tabs, the bars and the page have the same size and height. Three things came after these captures: the window buttons became smaller, one every 16 px with icons of 7 px; the selected tab curves into the page (`tab-feet` in `index.css`); and the mark is whole, above a title and the box, instead of half hidden behind it. Captures: [1280 × 820](design/phase-2/prompt-1280x820.png) and [880 × 600](design/phase-2/prompt-880x600.png).

All tests also pass on Node 22.24.0 in a clean copy. With Volta, `pnpm` picks its own Node whatever comes first on the `PATH`: `pnpm exec node -v` tells which one it is.

Not tested yet: Windows and macOS.

## Phase 3 results

Measured on 2026-12-22 on the same machine and in the same way as phase 2. "Real" means the real window with the real Claude (the `haiku` model).

| Question                                                             | Result                                          |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| Do quotes and steps light up together?                               | Yes, in both directions, with the mouse and with the keyboard |
| Do approving a part, asking for changes and rejecting work?          | Yes. The first two also with the real Claude: only the approved files were written |
| How long until a step that starts is on screen, with 60 steps?       | At most 0.3 s, from the database to the painted frame. The longest pause between frames was 35 ms |
| Does an update move a node or the view?                              | No, also after the user moved both (that part in Chromium) |
| Do permissions work?                                                 | Yes. A real command ran only after "Allow once" |
| Does a reply continue the conversation?                              | Yes, in the same session, with the real Claude  |
| Does a notification arrive in the background, and does a click on it bring the window back? | Yes, against a test server for notifications |

The Graph tab next to `docs/design/trama-visual.html` at 1280 × 820 has the same areas, and the nodes and the detail panel have the same width. The nodes are taller, because the reference has no status in them. Captures: [plan](design/phase-3/graph-1280x820.png) and [finished prompt](design/phase-3/done-1280x820.png), and at 880 × 600 [plan](design/phase-3/graph-880x600.png) and [finished prompt](design/phase-3/done-880x600.png).

### What only the real window showed

The browser hides some defects. These two passed every test and would have reached the user:

- The app opened empty, because of the frozen prototype described above.
- `line-clamp` does not count lines in WebKit when there are buttons inside the text.

## Phase 4 results

Measured on 2026-12-22 on Windows 11 with WSL2 (Ubuntu 26.04) and in containers. On Windows, the real window was driven through the debugging port of WebView2. None of these tools are part of the repository.

| Question                                                             | Result                                          |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| Does the Windows app complete a prompt in `\\wsl.localhost\Ubuntu-26.04\…`? | Yes, with the real Claude (`haiku`): plan, approval, permission and diff, in a folder with a space in its name |
| Does closing the app end the engine and Claude inside WSL?           | Yes, in 1.5 s, while a plan waited for approval |
| Does it say what to do when WSL has no Node?                         | Yes. The command it shows was run in a clean Ubuntu: before it the start fails with 41, after it the engine starts, and with Node 20 it fails with 42 |
| Does a project on the Windows disk work without Node?                | Yes, with the real `claude.exe` 2.1.356 and a local fake of the Messages API. The hooks ran, and changes from an edit and from a command were recorded |
| Do the Linux packages work without Node?                             | Yes: a whole prompt with the `.deb` and with the AppImage in an Ubuntu container without Node, with the fake Claude. The `.rpm` installs and opens on Fedora 45, and its engine completes the prompt; its window was not driven |
| Does the history reach another clone?                                | Yes, in the real window, with a repository that was cloned with git |
| Do the tests pass on native Windows?                                 | Yes, on Node 24. Two of them do not apply there |

Captures from Windows: [the history in another clone](design/phase-4/history-in-another-clone.png) and [WSL without Node](design/phase-4/wsl-without-node.png).

The Windows installers were built and their contents tested, but not installed: the `.msi` was unpacked with `msiexec /a`. Not tested yet: macOS, and Windows and Linux on ARM.

### What the other systems showed

- **An AppImage changes the environment of everything it starts.** `PYTHONHOME` and `LD_LIBRARY_PATH` reached Claude, and Python would not start in the project. Rust takes them out before it starts the engine.
- **Git for Windows checks files out with CRLF, and Claude writes LF.** A command that changed one line of such a file showed every line as changed.
- **On Windows, Claude Code offers PowerShell next to Bash.** The hooks match both. Otherwise changes made with PowerShell would only show up outside the plan.
- **A command that was cut off lost its changes**, on every system, because `SessionEnd` closed the session without looking at them.
- **`wsl.exe` prints its own errors on stdout**, translated, where the engine writes its messages. It also only warns when the folder does not exist, and goes on in `/`.
- **Windows has no SIGINT, but ends the children of a Node process with it.** The engine cannot leave a Claude behind when it crashes there.

## Phase 5 results

Measured on 2026-12-22 on the runners of GitHub, on Windows 11 and in containers.

| Question                                                  | Result                                                     |
| --------------------------------------------------------- | ---------------------------------------------------------- |
| Does everything pass on the three systems?                | Yes, on Ubuntu, Windows and macOS with Apple Silicon, with Node 22 |
| Does the release build every installer?                   | Yes: `.exe` and `.msi`, a `.dmg` for each kind of Mac, `.deb`, `.rpm` and `.AppImage`. It took 20 minutes |
| Do Node, the engine and the hooks run from the installers? | Yes, in the `.msi`, both `.dmg` and the `.deb`, each on the system that built it |
| Does the window open on macOS?                            | Yes, on [Intel](design/phase-5/macos-1920x1080.png) and on Apple Silicon |
| Do the Linux packages work on other versions?             | Yes: a whole prompt with the `.deb` on Ubuntu 24.04 and the AppImage on 26.04, with the fake Claude. The `.rpm` opens on Fedora 45, and its engine completes the prompt |
| Does the plugin install from this repository?             | Yes, with the command in the README. The checks of the plugin directory pass too |

Not tested yet: a prompt with the real Claude on macOS, the warnings that each system shows for an app that was downloaded, and ARM on Windows and Linux.

- **The window did not fit small screens.** On a Mac with 1024 × 768 its buttons were outside the screen, and on Windows the lower part was behind the taskbar. `preventOverflow` keeps it inside the free area. `tauri.macos.conf.json` replaces the whole window of `tauri.conf.json`, so the option is in both files, and a test compares them.
- **Two processes could not create the database together.** One of them failed at once with "database is locked", because SQLite ignores `busy_timeout` while a file changes to WAL. `openDb` tries again for up to 5 seconds. A Windows runner found it.
- **The first prompt from a terminal was stuck at "Loading…" in the app.** Nobody selected it. And an app that was already open did not notice `/trama:on`. The engine now looks for `.trama/` until the project is on, and announces the prompts it finds.
- **GitHub may have no Mac to give.** It cancels a job that waited for 15 minutes. Nothing is published then, and "Re-run failed jobs" goes on from there. Only Macs with Apple Silicon are missing, so since 2026-12-23 the checks run on Intel. The release still builds on both.

## Theme results

Measured on 2026-12-23 in the real window on Linux (WSL2 without a graphics card, on a virtual display) and in headless Chromium.

| Question                                                             | Result                                          |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| Is the window without a theme the same as before?                    | Yes. No pixel is different in Chromium, on both tabs, at 100%, 110%, 125% and 150% |
| Does the theme come back, without a flash of the old colours?        | Yes. The first colour that the window shows on the screen is already the one of the theme |
| Is a drag smooth?                                                    | In Chromium, 60 frames per second with 60 steps, the same as moving the graph. In the Linux window without a graphics card, 10 to 18 with 20 steps, and 7 to 13 with grain |
| Does grain change how light a surface is?                            | No. At the most, the mean of a channel changes by 3 of 255 |

Every change of a theme draws the whole window again, which is what takes the time without a graphics card.

Captures: [one colour, in Chromium](design/theme/one-colour-1280x820.png) and [three colours with grain, in the Linux window](design/theme/linux-1280x820.png).

Not tested yet: Windows and macOS.
