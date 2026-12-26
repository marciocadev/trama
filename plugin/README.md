# Trama plugin for Claude Code

Links Claude Code to the Trama desktop app. In a project that uses Trama, Claude splits each prompt into steps, waits for you to approve them in the app, and records which files each step changed.

## Install

Type this in Claude Code:

```
/plugin install trama --marketplace marciocadev/trama
```

Then start a new session, or run `/reload-plugins` in the open one. The [README of Trama](https://github.com/marciocadev/trama#use-the-plugin-in-claude-code-together-with-the-app) shows, step by step, how to use the plugin with the app.

You also need the [Trama app](https://github.com/marciocadev/trama/releases/latest), which is where you approve the plans, and Node 22.13 or later on the `PATH`. Prompts that you write in the app do not need this plugin: the app brings its own copy.

## What it does

The plugin only acts in projects that have a `.trama/` folder. Type `/trama:on` in Claude Code to turn it on for the current project. In every other project its hooks exit without doing anything.

### Tools of other MCP servers

A tool of another MCP server may write files, send something or spend credits. Without an approved step, Trama asks you before each call, also when a rule allows the tool and in `auto` mode. With one, Claude Code decides as usual, and the files that the tool changes in the project belong to the step.

Trama cannot tell which tools only read. In the app, choose **It only reads…** when one asks. Or write their names in `.trama/local/config.json`, which stays on your computer. A `*` at the end covers a whole server:

```json
{ "readOnlyTools": ["mcp__github__get_issue", "mcp__docs__*"] }
```

These tools then run without a question, with or without a plan.

When a prompt ends, its text, its steps and the names of the files they changed go to `.trama/history/`, to be committed with the project. Code and answers do not. Set `"history": false` in `.trama/config.json` to turn this off.

## Limits

The hooks stop normal edits that have no approved step, but they are not a sandbox:

- A shell command you allow can still change files. Trama records what git detects, so in a folder without git those changes go unnoticed.
- What a tool of an MCP server does outside the project is not recorded and cannot be undone. In the project it is like a shell command: without git, its changes go unnoticed.
- With `claude -p` in a terminal nobody can answer, so a tool of an MCP server that is not in `readOnlyTools` is denied without an approved step.
- The hooks need Node 22.13 or later on the `PATH`. If they cannot start, Claude Code carries on without them: it asks you before each edit in `manual` mode, but edits go through in `acceptEdits` and `auto` mode, and so do the tools of MCP servers that a rule allows.
- In `auto` mode Claude Code decides on shell commands by itself. An edit outside the scope of the step still asks you.
