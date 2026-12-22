# Trama

Trama is a desktop app for Claude Code. You write a prompt, see how Claude split it into steps, approve the plan, and follow the code each step wrote.

**Status:** phase 0. The Claude Code plugin works and its integration is proven; the engine and the desktop app do not exist yet. The plan for the project is in [TRAMA.md](TRAMA.md) (in Portuguese).

## Development

You need Node 22.18 or later, pnpm 12 and Claude Code, signed in.

```bash
pnpm install
pnpm build      # bundles the plugin into plugin/dist
pnpm check      # types, lint, bundle up to date, tests
pnpm simulate   # plays the app against the real Claude; uses your Claude plan, takes about 4 minutes
```

To try the plugin in the terminal, open any project with `claude --plugin-dir <path to this repository>/plugin` and type `/trama:on`. There is no app to approve plans with yet.

See [docs/architecture.md](docs/architecture.md) for how the parts fit together and what phase 0 found out.

## License

MIT
