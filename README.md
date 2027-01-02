# <img src="docs/design/trama-simbolo.svg" alt="" width="48" align="absmiddle"> Trama

Trama is a desktop app for Claude Code. You write a prompt, see how Claude split it into steps, approve the plan, and follow the code each step wrote.

![The plan for a prompt as a graph of steps, waiting for approval](docs/images/plan.png)

- **See the plan before the code.** Each step shows which part of your prompt it comes from, or that Claude inferred it, and why.
- **Decide before Claude edits.** Approve everything or only some steps, ask for changes, or reject the plan. Shell commands ask for your permission too, unless you choose Auto. The tools of other MCP servers ask until a step is approved, except the ones that you marked as only reading.
- **Or let it start right away.** With "Start right away", the plan does not wait: you follow it while Claude works, review the code at the end and undo what you do not want. Commands run as with Auto, and an edit outside a step is marked instead of asking. "Review first" is how Trama starts. What a command does outside the project, such as a push, cannot be undone.
- **Show what you mean.** Paste a screenshot in the prompt box or in a reply, drop it there, or choose a file. The images stay with the prompt, and never go to the repository.
- **Choose how much Claude thinks.** The prompt box has the models that your Claude Code offers, with their versions, and the effort level. Each prompt says which ones it ran with.
- **Choose who decides on commands.** With "Ask me", you answer each command in the app, once or always for that kind of command. With "Auto", Claude Code decides, once you approve a step. With "Review first", the plan and the edits outside it still ask you. Auto is not a guarantee of safety: a command that it lets through can change files outside the plan, and Trama shows them as out of scope.
- **Read the code without leaving.** The **Code** tab has the files of the project, and marks the ones that a prompt changed. Beside each line is the step that wrote it, and on the right, why. `Ctrl+P` finds a file by its name from any tab, and `Ctrl+/` lists every shortcut (`⌘P` and `⌘/` on a Mac).
- **Find out why a file changed.** Each step has the files it wrote, their diffs and how its criteria were checked. Changes outside the plan stand out, and any file opens in your editor at the line that changed.
- **Comment on lines of the code.** Click on the number of a line, in a diff or in the Code tab, or drag over many. The comments wait beside the reply box, also when you close the app, and go to Claude in one message with the file, the lines and the code of each. The answer is a new plan.
- **Know what a prompt used.** Each one says how long Claude worked, the tokens of each model and an estimated cost, and the graph shows how much of it each step took. "Usage…" in the "…" menu adds up the week and the month of the project.
- **Undo what you do not want.** Put back a whole step or one of its files. Trama shows what will happen first, and never writes over a file that changed since.

![The same prompt when it is done, with the files of a step](docs/images/done.png)

## Install the app

Download it from the [latest release](https://github.com/marciocadev/trama/releases/latest):

| System                                                 | File                                         |
| ------------------------------------------------------ | -------------------------------------------- |
| Windows 10 or 11, also for projects inside WSL         | `x64-setup.exe`, or the `.msi`               |
| macOS 13.5 or later                                    | `aarch64.dmg` (Apple Silicon) or `x64.dmg` (Intel) |
| Ubuntu 24.04, Debian 13, Fedora 40 or later (x64)      | `.deb`, `.rpm` or `.AppImage`                |

The installers are not signed with a paid certificate, so the system warns you the first time:

- **Windows:** choose "More info" and then "Run anyway".
- **macOS:** try to open Trama once, and then choose "Open Anyway" in System Settings, under Privacy & Security.

You also need:

- [Claude Code](https://code.claude.com/docs), signed in, in the same system as the project. For a project in WSL, install it in the distribution.
- Node 22.13 or later only for projects in WSL, and to use the plugin in the terminal. The app brings its own Node for everything else.

Then open the folder of a project and write a prompt. The app brings the plugin too, so there is nothing else to install.

### Updates

When there is a new version, the title bar shows **Update**. It opens a window with what changed and the button that installs it. Trama closes, opens again with the same projects, and asks first if that stops a prompt. You can also look for one in the "…" menu, under **Check for updates…**.

- Version 0.5.0 and earlier do not know how to update. Install the next one by hand, as you did the first time.
- After a `.deb` or a `.rpm`, the window has a link to the download page, because those belong to the system.
- An `.AppImage` is replaced where it is and keeps its file name, also when the name has the old version in it.
- Trama only installs what was signed with the key of this project.

To know this, Trama asks GitHub once a day while it is open, and when it starts. GitHub sees the address of your computer on the internet, as with any download. Nothing about you, your projects or your prompts goes with it. To turn this off, open **Check for updates…** and uncheck "Look for a new version once a day".

The app does not update the plugin in your terminal. It tells you when that one is older.

## Use the plugin in Claude Code together with the app

With the plugin, prompts that you write in Claude Code itself also go to the graph: you write in the terminal and approve in the app. If you only write prompts in the app, skip this part.

### 1. Install the plugin, once

Install the [app](#install-the-app) first. Then open a terminal, and check that `node --version` says 22.13 or later. For projects in WSL, use a terminal of the distribution for every step.

Start Claude Code with `claude`, and type:

```
/plugin install trama --marketplace marciocadev/trama
```

Then type `/reload-plugins`, or start a new session. This needs Claude Code 2.1.275 or later; `claude update` installs the latest one.

### 2. Turn Trama on, once in each project

1. Start `claude` in the folder of the project and type `/trama:on`. It creates the `.trama/` folder, and Claude answers that Trama is on. The plugin does nothing in projects without this folder.
2. In the app, choose **Open** and pick the same folder. The app asks whether you trust it the first time. From Windows, a project in WSL is under `\\wsl.localhost\`, in the name of the distribution.

### 3. Write in Claude Code, approve in the app

1. Write your prompt in Claude Code, as always. Claude reads the code, proposes a plan and stops at "Waiting for the user in Trama".
2. In the app, open the **Graph** tab. If the project has other prompts, choose the one with the hand, which is waiting for you.
3. Look at the steps. Select one to see its criteria and the files it may change, and uncheck what you do not want.
4. Choose **Approve**. **Request changes** sends Claude back to the plan with what you wrote about it, and with the notes that you left on single steps. The next plan says what came of them. **Reject** ends it.
5. Claude goes on in the terminal by itself. When it wants to run a shell command, it asks you there, not in the app.
6. Follow the steps in the app. Each one shows the files it wrote, their diffs and how its criteria were checked.

To update the plugin later, run `claude plugin update trama@trama`. If something does not work, see [the limits of the plugin](plugin/README.md#limits).

## Check the project after each prompt

Claude says how it checked each step. To see for yourself, choose **Checks…** in the "…" menu and write the command that checks the project, such as `pnpm test`. Trama runs it when a prompt that changed files ends, also one from the terminal, and the prompt shows whether it passed, with the output.

- The command runs on your computer without asking each time. It stays in the settings of the app, so a repository that you clone cannot set it.
- When it fails, **Ask Claude to fix it** writes the reply, and you send it. **Send failures to Claude by itself** also sends it, up to the number of times that you choose. You still approve each plan, unless you sent the prompt with "Start right away".
- It stops at a time limit, or when you choose **Stop**. The next prompt waits until it ends.

## The history of a project

When a prompt ends, Trama writes its text, its steps and the list of files they changed to `.trama/history/`, so that they can be committed with the project. Code and answers stay on your computer, except for the lines that you comment on: they are part of the text of the prompt that you send. The images of a prompt and the output of the checks always stay on your computer. You can turn this off before the first prompt, or later with `"history": false` in `.trama/config.json`.

## Why "Trama"?

*Trama* is a Portuguese word with two meanings, and both describe what this software does.

The first comes from weaving. The *trama* is the weft: the thread that crosses back and forth through the warp and turns separate strands into fabric. The second comes from storytelling, where the *trama* is the plot: the sequence of connected events that explains how one thing led to another.

A prompt works the same way. It may look like a single block of text, but it carries many threads: requirements, constraints, details and intentions. When an AI coding agent acts on it, those threads spread across files and functions, and it becomes hard to tell which part of the request led to which change.

Trama keeps the threads visible. It takes the steps that Claude split a prompt into, lays them out as a graph, and connects each one to the code changes it produced. You can see how the pieces cross and hold together, and follow the story from what you asked for to what was built.

Trama: follow the thread from prompt to code.

## Development

You need Node 22.18 or later, pnpm 12, Rust, the [system libraries of Tauri](https://v2.tauri.app/start/prerequisites/) and Claude Code, signed in.

```bash
pnpm install
pnpm build      # bundles the plugin and the engine
pnpm check      # types, lint, plugin bundle up to date, Rust, tests
pnpm simulate   # plays the app against the real Claude; uses your Claude plan

pnpm --filter desktop tauri dev   # the app
pnpm --filter desktop tauri build # its installers, for the system you are on
pnpm --filter desktop dev         # its page in a browser, with made-up data
```

To try the plugin in the terminal, open any project with `claude --plugin-dir <path to this repository>/plugin` and type `/trama:on`. Open the same project in the app to approve its plans.

To publish a version, run `pnpm bump 0.2.0`, commit, and push the tag `v0.2.0`. GitHub Actions then checks everything, builds the installers of the three systems, updates an old Trama to each of them and publishes the release.

The updates are signed. The public key is in `apps/desktop/src-tauri/tauri.conf.json`, and the release stops without the private one, in the secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` of the repository. To make a pair, run `pnpm --filter desktop tauri signer generate -w <file outside the repository>`. Keep a copy of the private key and of its password in a safe place: the apps that are installed accept no other key, so without them everybody has to install the next version by hand.

See [docs/architecture.md](docs/architecture.md) for how the parts fit together and what was measured, and [docs/protocol.md](docs/protocol.md) for the messages between the app and the engine. The specification is in [TRAMA.md](TRAMA.md), in Portuguese.

## Credits

Trama uses [React Flow](https://reactflow.dev), by xyflow, to draw the graph, and the [Monaco Editor](https://github.com/microsoft/monaco-editor), by Microsoft, to show the code. Both are free software too, under the MIT license.

The licenses of everything inside the app are in its "…" menu, under **Licenses…**, and in the file `THIRD_PARTY_LICENSES.txt` that is installed with it. The plugin has [its own](plugin/THIRD_PARTY_LICENSES.txt).

## License

MIT
