# Trama

Trama is a desktop app (Tauri 2) and a Claude Code plugin. The user writes a prompt, Claude proposes a plan as a graph of steps, the user approves it in the app, and hooks record the code each step wrote. Only the plugin and a minimal `core` exist so far (phase 0). `TRAMA.md` is the specification, in Portuguese; everything else in this repository is in English. Work on one phase at a time, and only when the user asks for it.

## Packages

- `packages/core`: schema, database and rules. Source TypeScript, imported without a build.
  - `@trama/core/decisions` holds the user's decisions. Only the app side may import it.
- `packages/plugin-src`: sources of the MCP server (`mcp.ts`) and of the hooks (`hook.ts`).
- `plugin`: the published plugin. `plugin/dist` is generated and committed.
- `scripts/simulate-app.ts`: plays the app against the real `claude`.
- Later phases: `packages/engine` (phase 1), `apps/desktop` (phase 2).

## Commands

- `pnpm check`: types, lint, `plugin/dist` up to date, tests. Must pass before a commit.
- `pnpm build`: rebuild `plugin/dist`.
- `pnpm format`: fix formatting and lint.
- `pnpm simulate [connect] [guard] [permission] [enable] [plan]`: real integration. Spends the user's Claude usage.
- `claude plugin validate --strict ./plugin` and `claude plugin validate --strict .`

## Rules

- SQL only in `packages/core`; `invoke` only in `apps/desktop/src/lib/tauri.ts`.
- Rust holds no business rules.
- Never expose approve, reject or review to the model.
- Rebuild `plugin/dist` after changing `core` or `plugin-src`.
- No literal colours in components; use the tokens.
- Read the React Flow 13 migration guide before touching the graph.
- Ardia is a visual reference only: never copy its code or assets.
- Do not invent Claude Code flags, fields or APIs: check `claude --help` and https://code.claude.com/docs.
- `TRAMA.md` belongs to the user: do not edit or reformat it.
