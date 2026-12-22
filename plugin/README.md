# Trama plugin for Claude Code

Links Claude Code to the Trama desktop app. In a project that uses Trama, Claude splits each prompt into steps, waits for you to approve them in the app, and records which files each step changed.

The plugin only acts in projects that have a `.trama/` folder. Type `/trama:on` in Claude Code to turn it on for the current project. In every other project its hooks exit without doing anything.

The hooks need Node 22.13 or later on the `PATH`. They stop normal edits that have no approved step, but they are not a sandbox: a shell command you allow can still change files.
