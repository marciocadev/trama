---
description: Turn on Trama for this project, so each prompt becomes a plan the user approves in the Trama app.
disable-model-invocation: true
---

The user has just turned on Trama for this project. The `.trama/` folder already exists: do not create or edit it.

1. Call the Trama tool `plan_get` once to confirm the connection.
2. If it fails, tell the user the exact error and stop.
3. If the user wrote a request after the command, handle it under the Trama rules you received: $ARGUMENTS
4. Otherwise, say in one sentence that Trama is on and ask what they want to build.
