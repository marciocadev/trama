import type { PromptGraph } from "@trama/core/protocol";

type Past = Pick<PromptGraph, "text" | "status"> &
  Partial<Pick<PromptGraph, "answer" | "failure" | "source" | "imported">> & {
    minutesAgo: number;
    /** Titles of its steps. */
    steps?: string[];
    /** Numbers of the prompts whose last step the first one depends on. */
    after?: number[];
    /** Number of the prompt whose conversation it continues. */
    continues?: number;
  };

/** Oldest first. Together with the last one they show every way a prompt can end. */
export const PAST_PROMPTS: Past[] = [
  {
    text: "Set up the project with Fastify",
    status: "done",
    minutesAgo: 30_000,
    steps: ["Fastify with TypeScript", "Script that starts the server"],
  },
  {
    text: "Add a health check route",
    status: "done",
    minutesAgo: 28_000,
    steps: ["Route at /health"],
    after: [1],
    continues: 1,
  },
  { text: "Which routes have no tests?", status: "answered", minutesAgo: 9_000 },
  {
    text: "Validate the body of every POST",
    status: "done",
    imported: true,
    minutesAgo: 7_300,
    steps: ["Schema for each route", "Errors that say which field is wrong"],
    after: [1],
  },
  {
    text: "Move the configuration to environment variables",
    status: "rejected",
    minutesAgo: 6_000,
    steps: ["Read the variables in one place"],
  },
  {
    text: "Paginate the list of orders",
    status: "done",
    source: "terminal",
    minutesAgo: 4_400,
    steps: ["Cursor in the query", "Link to the next page"],
    after: [4],
  },
  {
    text: "Replace the logger",
    status: "failed",
    failure: {
      code: "usage_limit",
      message: "You've hit your limit. It resets at 6pm.",
    },
    minutesAgo: 3_100,
  },
  { text: "Upgrade the database driver", status: "interrupted", minutesAgo: 1_500 },
  {
    text: "Why is the build slow?",
    status: "answered",
    answer:
      "The type checker runs twice: once in the bundler and once in the test script. Removing it from the bundler saves about 40 seconds.",
    minutesAgo: 400,
  },
  {
    text: "Extract the mailer",
    status: "done",
    answer: "The mailer is now its own module, `src/mailer.ts`, with the same behaviour as before.",
    minutesAgo: 180,
    steps: ["Module for the mailer"],
    after: [1],
  },
  {
    text: "Tests for the cart",
    status: "failed",
    failure: {
      code: "claude_error",
      message: "API Error: the connection was closed before the answer was complete.",
    },
    minutesAgo: 65,
  },
];

export const FILES = [
  "package.json",
  "README.md",
  "src/auth.ts",
  "src/config.ts",
  "src/mailer.ts",
  "src/routes/admin.ts",
  "src/routes/cart.ts",
  "src/routes/health.ts",
  "src/routes/orders.ts",
  "src/server.ts",
  "test/cart.test.ts",
  "test/orders.test.ts",
];
