<img src="docs/design/trama-simbolo.svg" alt="" width="112">

# Trama

Trama is a desktop app for Claude Code. You write a prompt, see how Claude split it into steps, approve the plan, and follow the code each step wrote.

**Status:** phase 4. The app covers the whole way of a prompt: plan, approval, permissions, diffs, review and reply. It runs on Linux and Windows, also with projects inside WSL. macOS was not tested yet, and there are no releases: build the installers yourself. The plan for the project is in [TRAMA.md](TRAMA.md) (in Portuguese).

## What you need

- Claude Code, signed in, in the same system as the project. For a project in WSL, install it in the distribution.
- Node 22.13 or later only for projects in WSL, and to use the plugin in the terminal. The app brings its own Node for everything else.

## The history of a project

When a prompt ends, Trama writes its text, its steps and the list of files they changed to `.trama/history/`, so that they can be committed with the project. Code and answers stay on your computer. You can turn this off before the first prompt, or later with `"history": false` in `.trama/config.json`.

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

See [docs/architecture.md](docs/architecture.md) for how the parts fit together and what was measured, and [docs/protocol.md](docs/protocol.md) for the messages between the app and the engine.

## License

MIT
