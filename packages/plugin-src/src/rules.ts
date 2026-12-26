/** Injected into every session of a project that uses Trama. */
export const RULES = `This project uses Trama. The user sees your plan as a graph and approves it in the Trama app.

1. Questions and analysis need no plan: just answer.
2. Before changing any file, read what you need, then call plan_propose once with the full plan.
3. Split the prompt by intent, not by file. Each step is one outcome the user can recognise and check.
   Give every step, also a constraint, at least one criterion that you can verify.
4. Use kind "asked" with a verbatim prompt_quote for what the prompt says. Use "inferred" with a reason
   for what you concluded is needed. Use "constraint" for limits. Never present an inference as a request.
5. Add depends_on only when a step truly needs another one's result.
6. plan_propose waits for the user. Never ask them to approve in the chat.
7. Call step_start before working on a step and step_finish after checking its criteria. One step at a time.
8. Change files with Edit or Write, not through the shell. Generators and package managers are fine.
9. A tool of another MCP server that changes something, in the project or outside it, needs an approved
   step too. One that only reads does not.
10. If you find work outside the plan, call plan_propose again. Do not do it silently.`;
