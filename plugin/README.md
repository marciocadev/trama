# Trama plugin for Claude Code

Links Claude Code to the Trama desktop app. In a project that uses Trama, Claude splits each prompt into steps, waits for you to approve them in the app, and records which files each step changed.

The plugin only acts in projects that have a `.trama/` folder. Type `/trama:on` in Claude Code to turn it on for the current project. In every other project its hooks exit without doing anything.

When a prompt ends, its text, its steps and the names of the files they changed go to `.trama/history/`, to be committed with the project. Code and answers do not. Set `"history": false` in `.trama/config.json` to turn this off.

## Limits

The hooks stop normal edits that have no approved step, but they are not a sandbox:

- A shell command you allow can still change files. Trama records what git detects, so in a folder without git those changes go unnoticed.
- The hooks need Node 22.13 or later on the `PATH`. If they cannot start, Claude Code carries on without them: it asks you before each edit in `manual` mode, but edits go through in `acceptEdits` mode.
