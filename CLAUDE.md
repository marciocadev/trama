# Trama

Trama is a desktop app (Tauri 2) and a Claude Code plugin. The user writes a prompt, Claude proposes a plan as a graph of steps, the user approves it in the app, and hooks record the code each step wrote. All the phases of the specification are done. `TRAMA.md` is the specification, in Portuguese; everything else in this repository is in English.

## Packages

- `packages/core`: schema, database and rules. Source TypeScript, imported without a build.
  - `@trama/core/decisions` holds the user's decisions, and `undo.ts` behind it. Only the app side may import it.
  - `authors.ts` tells who wrote each line of a file. It has no Node imports, because the demonstration uses it.
  - `revision.ts` compares a plan with the one that the user sent back. No Node imports either.
  - `checks.ts` keeps how the checks of the project ended, and `fix.ts` writes the message for Claude. No Node imports in `fix.ts`.
  - `costs.ts` divides the cost of a prompt between its plan, its steps and the rest. A new model needs its price there.
  - `history.ts` writes and reads `.trama/history`. What it imports never authorises an edit.
- `packages/plugin-src`: sources of the MCP server (`mcp.ts`) and of the hooks (`hook.ts`).
- `plugin`: the published plugin. `plugin/dist` is generated and committed.
- `packages/engine`: one Node process per open project. Starts `claude` and serves the app (`docs/protocol.md`).
  - `src/meter.ts` follows which step each answer of the API worked on.
  - `src/command.ts` runs the command that checks a project. It comes from the settings of the app, never from the project.
  - `test/fake-claude.ts` replaces Claude in the tests and runs the real hooks and MCP server.
- `scripts/simulate-app.ts`: drives the engine with the real `claude`.
- `scripts/prepare-sidecar.mjs`: downloads the Node that the app ships, `trama-node`.
- `scripts/licenses.ts`: collects the licenses of what is shipped, and stops when a library has none.
- `scripts/check-package.mjs`: unpacks the installer of this system and runs what is inside.
- `scripts/check-window.ts`: builds the app and uses it in its real window, with the fake Claude. `webdriver.ts` is its driver.
- `scripts/update-manifest.ts`: checks the signatures of a release and writes its `latest.json`.
- `scripts/check-update.ts`: lets an old app update itself to the packages just built.
- `.github/workflows`: `ci.yml` checks the three systems, and the real window on Windows and Linux. `release.yml` publishes the installers of a `v*` tag.
- `apps/desktop`: the window. `src` is React, `src-tauri` is Rust.
  - `src/app/controller.ts` has every action of the user; components call it and follow its store.
  - `src/app/shortcuts.ts` has every shortcut. The page listens to that list, and the menus and the dialog show it.
  - `src/features/graph` draws the graph, `plan` approves it, `detail` shows steps, diffs and permissions.
  - `src/features/comments` shows what the user writes about lines of the code. `src/lib/comments.ts` finds the lines again and writes the message for Claude.
  - `src/features/images` shows the images of a prompt. `src/app/images.ts` has the ones that were not sent, and `src/lib/images.ts` makes them ready for Claude.
  - `src/lib/drops.ts` and `src-tauri/src/drops.rs` give the page the files that are dropped on Linux, where WebKit hides them.
  - `src/features/usage` shows the time, the tokens and the estimated cost of a prompt, of its steps and of the project.
  - `src/features/checks` shows how the checks of the project ended, and asks for their command.
  - `src/features/code` shows the files, their code and which step wrote each line. Only its `monaco.ts` knows Monaco, and loads with the tab or with a diff.
  - `src-tauri/src/wsl.rs` starts the engine inside WSL, and `login.sh` finds the user's `PATH`.
  - `src/app/updates.ts` follows a new version of the app, `src/features/update` shows it, and `src-tauri/src/update.rs` downloads and installs it.
  - `src/lib/editors.ts` knows how each editor opens a file, and `src-tauri/src/editor.rs` starts it.
  - `src/lib/theme.ts` turns the theme of the user into tokens, and `src/features/theme` edits it.
  - `src/demo` replaces Tauri and the engine in a normal browser. `?demo=` opens each situation.

## Commands

- `pnpm check`: types, lint, `plugin/dist` up to date, Rust, tests. Must pass before a commit.
- `pnpm build`: rebuild `plugin/dist` and the engine.
- `pnpm format`: fix formatting and lint.
- `pnpm bump <version>`: the same version in every manifest. Then commit and tag it.
- `pnpm --filter desktop dev`: the page in a browser, with demonstration data.
- `pnpm --filter desktop tauri dev`: the real app. `tauri build` makes the installers of this system.
- `pnpm window [--times <number>] [--no-build]`: a whole prompt in the real window, on Windows or Linux, with data of its own. Linux needs `webkitgtk-webdriver` (`webkit2gtk-driver` before Ubuntu 26.04), and `xvfb-run -a pnpm window` hides the window.
- `pnpm simulate [plan] [partial] [notes] [question] [usage] [effort] [image] [auto] [direct] [always] [guard] [allow] [deny] [failing] [cancel]`: real integration. Spends the user's Claude usage.
- `claude plugin validate --strict ./plugin` and `claude plugin validate --strict .`

## Rules

- SQL only in `packages/core`; `invoke` only in `apps/desktop/src/lib/tauri.ts`.
- Rust holds no business rules.
- Never expose approve, reject, review or undo to the model.
- Rebuild `plugin/dist` after changing `core` or `plugin-src`.
- No literal colours in components; use the tokens.
- Read the React Flow 13 migration guide before touching the graph.
- Code and tests also run on native Windows: no `sh`, no SIGINT, `\` in paths, CRLF from git.
- Try changes of the page in the real window too: WebKit and the packaged app behave differently from a browser.
- Ardia is a visual reference only: never copy its code or assets.
- Do not invent Claude Code flags, fields or APIs: check `claude --help` and https://code.claude.com/docs.
- `TRAMA.md` belongs to the user: do not edit or reformat it.
