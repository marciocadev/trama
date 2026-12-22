# Trama

Trama is a desktop app for Claude Code. You write a prompt, see how Claude split it into steps, approve the plan, and follow the code each step wrote.

**Status:** phase 2. The window opens, sends prompts to Claude and shows the answers and the history. Plans cannot be reviewed or approved in it yet, so for now it is useful for questions. The plan for the project is in [TRAMA.md](TRAMA.md) (in Portuguese).

## Development

You need Node 22.18 or later, pnpm 12, Rust, the [system libraries of Tauri](https://v2.tauri.app/start/prerequisites/) and Claude Code, signed in.

```bash
pnpm install
pnpm build      # bundles the plugin and the engine
pnpm check      # types, lint, plugin bundle up to date, Rust, tests
pnpm simulate   # plays the app against the real Claude; uses your Claude plan

pnpm --filter desktop tauri dev   # the app
pnpm --filter desktop dev         # its page in a browser, with made-up data
```

To try the plugin in the terminal, open any project with `claude --plugin-dir <path to this repository>/plugin` and type `/trama:on`. The app cannot approve plans yet.

See [docs/architecture.md](docs/architecture.md) for how the parts fit together and what was measured, and [docs/protocol.md](docs/protocol.md) for the messages between the app and the engine.

## License

MIT
