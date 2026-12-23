import type { Asked, ChangeContent, ChangeView, StepView } from "@trama/core/protocol";

type File = {
  file: string;
  operation: ChangeView["operation"];
  patch: string | null;
  skippedReason?: ChangeContent["skippedReason"];
  outOfScope?: boolean;
};
export type PlannedStep = {
  title: string;
  description: string;
  kind: StepView["kind"];
  /** The words of the prompt that it answers to. */
  quote?: string;
  reason?: string;
  scope: string[];
  /** Positions in the plan, from 1, or ids of steps of other prompts. */
  dependsOn: (number | string)[];
  criteria: { text: string; evidence: string }[];
  files: File[];
};

const HASHES: PlannedStep = {
  title: "Store password hashes",
  description: "Adds a column for the hash and one function that hashes and one that compares.",
  kind: "inferred",
  reason: "The users table has no credentials, and a login cannot work without them.",
  scope: ["src/users/**", "migrations/*.sql"],
  dependsOn: [],
  criteria: [
    { text: "Uses scrypt with a salt for each user", evidence: "src/users/password.ts:9" },
    { text: "Existing users keep working", evidence: "The new column accepts null." },
  ],
  files: [
    {
      file: "migrations/004_password.sql",
      operation: "created",
      patch: `--- /dev/null
+++ b/migrations/004_password.sql
@@ -0,0 +1,2 @@
+-- Users created before this have no password yet.
+ALTER TABLE users ADD COLUMN password_hash TEXT;
`,
    },
    {
      file: "src/users/password.ts",
      operation: "created",
      patch: `--- /dev/null
+++ b/src/users/password.ts
@@ -0,0 +1,14 @@
+import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
+
+const LENGTH = 64;
+
+/** Returns the salt and the hash, ready to be stored. */
+export function hashPassword(password: string): string {
+  const salt = randomBytes(16).toString("hex");
+  return \`\${salt}:\${scryptSync(password, salt, LENGTH).toString("hex")}\`;
+}
+
+export function isPassword(password: string, stored: string): boolean {
+  const [salt = "", hash = ""] = stored.split(":");
+  return timingSafeEqual(Buffer.from(hash, "hex"), scryptSync(password, salt, LENGTH));
+}
`,
    },
  ],
};

const LOGIN: PlannedStep = {
  title: "Login endpoint that returns a JWT",
  description: "POST /login checks the password and returns a token that lasts 15 minutes.",
  kind: "asked",
  quote: "login endpoint with JWT",
  scope: ["src/auth.ts", "src/routes/**", "package.json"],
  dependsOn: [],
  criteria: [
    { text: "A wrong password returns 401", evidence: "test/login.test.ts:18" },
    { text: "The token expires after 15 minutes", evidence: "src/auth.ts:12" },
  ],
  files: [
    {
      file: "src/auth.ts",
      operation: "modified",
      patch: `--- a/src/auth.ts
+++ b/src/auth.ts
@@ -1,9 +1,18 @@
+import jwt from "jsonwebtoken";
 import { config } from "./config.ts";
+import { isPassword } from "./users/password.ts";
 
-export function login() {
-  throw new Error("Not implemented");
+const LIFETIME = "15m";
+
+/** Returns a token, or null when the name or the password is wrong. */
+export async function login(name: string, password: string): Promise<string | null> {
+  const user = await findUser(name);
+  if (!user?.passwordHash || !isPassword(password, user.passwordHash)) return null;
+  return jwt.sign({ sub: user.id, role: user.role }, config.secret, {
+    expiresIn: LIFETIME,
+  });
 }
 
 export function logout(session: Session): void {
   session.end();
 }
`,
    },
    {
      file: "src/routes/login.ts",
      operation: "created",
      patch: `--- /dev/null
+++ b/src/routes/login.ts
@@ -0,0 +1,8 @@
+import type { FastifyInstance } from "fastify";
+import { login } from "../auth.ts";
+
+export function loginRoute(app: FastifyInstance): void {
+  app.post<{ Body: Credentials }>("/login", async ({ body }, reply) => {
+    const token = await login(body.name, body.password);
+    return token ? { token } : reply.code(401).send({ error: "Wrong name or password" });
+  });
+}
`,
    },
  ],
};

const PROTECT: PlannedStep = {
  title: "Protect the admin routes",
  description: "Every route under /admin asks for a token with the role admin.",
  kind: "asked",
  quote: "protect the admin routes",
  scope: ["src/routes/admin.ts", "src/auth.ts"],
  dependsOn: [1, 2],
  criteria: [{ text: "Without a token, /admin returns 401", evidence: "test/admin.test.ts:7" }],
  files: [
    {
      file: "src/routes/admin.ts",
      operation: "modified",
      patch: `--- a/src/routes/admin.ts
+++ b/src/routes/admin.ts
@@ -1,7 +1,9 @@
 import type { FastifyInstance } from "fastify";
+import { requireRole } from "../auth.ts";
 import { listUsers } from "../users/list.ts";
 
 export function adminRoutes(app: FastifyInstance): void {
+  app.addHook("onRequest", requireRole("admin"));
   app.get("/admin/users", listUsers);
   app.get("/admin/health", () => ({ ok: true }));
 }
`,
    },
  ],
};

export const LOGIN_PLAN = [HASHES, LOGIN, PROTECT];

const LIMIT: PlannedStep = {
  title: "Limit the attempts to sign in",
  description: "After five wrong passwords, a name has to wait for a minute.",
  kind: "inferred",
  reason: "You asked for it when you reviewed the first plan.",
  scope: ["src/auth.ts"],
  dependsOn: [2],
  criteria: [{ text: "The sixth attempt returns 429", evidence: "test/login.test.ts:41" }],
  files: [],
};

/** Each note changes its step, and what is about the whole plan brings another step. */
export function revisePlan({ feedback, notes }: Asked): PlannedStep[] {
  const steps = LOGIN_PLAN.map((step, index) => {
    const note = notes.find(({ ordinal }) => ordinal === index + 1);
    if (!note) return step;
    const criterion = { text: note.text, evidence: "test/login.test.ts:52" };
    return { ...step, criteria: [...step.criteria, criterion] };
  });
  return feedback ? [...steps, LIMIT] : steps;
}

export const RESET_PROMPT = `Let people reset their password by email. The link works once and for one hour.

Do not add any new dependency, and keep the sign-in page as it is. When the address is unknown, answer the same as when it is known, so that nobody can find out who has an account.`;

/** Finished, with something of everything that can be reviewed. `mailer` is from another prompt. */
export const resetPlan = (mailer: string): PlannedStep[] => [
  {
    title: "Tokens that work once",
    description: "A table of tokens with an expiry date. Using one deletes it.",
    kind: "asked",
    quote: "The link works once and for one hour.",
    scope: ["src/reset/**", "migrations/*.sql"],
    dependsOn: [],
    criteria: [
      { text: "A used link returns 410", evidence: "test/reset.test.ts:22" },
      { text: "A link of 61 minutes returns 410", evidence: "test/reset.test.ts:31" },
    ],
    files: [
      {
        file: "src/reset/tokens.ts",
        operation: "created",
        patch: `--- /dev/null
+++ b/src/reset/tokens.ts
@@ -0,0 +1,6 @@
+const HOUR = 60 * 60 * 1000;
+
+export function createToken(userId: string): Token {
+  return { id: crypto.randomUUID(), userId, expiresAt: Date.now() + HOUR };
+}
+
`,
      },
      {
        file: "src/reset/tokens.ts",
        operation: "modified",
        patch: `--- a/src/reset/tokens.ts
+++ b/src/reset/tokens.ts
@@ -3,4 +3,9 @@
 export function createToken(userId: string): Token {
   return { id: crypto.randomUUID(), userId, expiresAt: Date.now() + HOUR };
 }
 
+/** Deletes the token, so that it cannot be used again. */
+export function useToken(id: string): string | null {
+  const token = tokens.take(id);
+  return token && token.expiresAt > Date.now() ? token.userId : null;
+}
`,
      },
    ],
  },
  {
    title: "Send the link",
    description: "POST /reset looks for the address and sends the message.",
    kind: "asked",
    quote: "Let people reset their password by email.",
    scope: ["src/reset/**", "src/routes/**"],
    dependsOn: [1, mailer],
    criteria: [{ text: "The message has the link", evidence: "test/reset.test.ts:9" }],
    files: [
      {
        file: "src/routes/reset.ts",
        operation: "created",
        patch: `--- /dev/null
+++ b/src/routes/reset.ts
@@ -0,0 +1,3 @@
+export function resetRoute(app: FastifyInstance): void {
+  app.post("/reset", async ({ body }) => sendLink(body.address));
+}
`,
      },
      {
        file: ".env.example",
        operation: "modified",
        patch: null,
        skippedReason: "sensitive",
        outOfScope: true,
      },
    ],
  },
  {
    title: "Text of the message",
    description: "",
    kind: "asked",
    quote: "by email",
    scope: ["src/reset/message.ts"],
    dependsOn: [2],
    criteria: [
      { text: "Plain text, with no pictures", evidence: "It was sent with an attachment." },
    ],
    files: [],
  },
  {
    title: "No new dependency",
    description: "Only what the project already has, and nothing changes in the sign-in page.",
    kind: "constraint",
    quote: "Do not add any new dependency, and keep the sign-in page as it is.",
    scope: [],
    dependsOn: [],
    criteria: [{ text: "package.json is the same", evidence: "git diff --stat package.json" }],
    files: [],
  },
  {
    title: "Limit the requests of one address",
    description: "An address can ask for three links in an hour.",
    kind: "inferred",
    reason: "Without it, anyone could fill the inbox of someone else.",
    scope: ["src/reset/**", "src/routes/**"],
    dependsOn: [2],
    criteria: [{ text: "The fourth request sends nothing", evidence: "test/reset.test.ts:40" }],
    files: [
      {
        file: "src/routes/reset.ts",
        operation: "modified",
        patch: `--- a/src/routes/reset.ts
+++ b/src/routes/reset.ts
@@ -1,3 +1,4 @@
 export function resetRoute(app: FastifyInstance): void {
-  app.post("/reset", async ({ body }) => sendLink(body.address));
+  const limit = perAddress({ max: 3, minutes: 60 });
+  app.post("/reset", { preHandler: limit }, async ({ body }) => sendLink(body.address));
 }
`,
      },
    ],
  },
];

export const OUTSIDE_FILES: File[] = [
  {
    file: "package-lock.json",
    operation: "modified",
    patch: `--- a/package-lock.json
+++ b/package-lock.json
@@ -1,5 +1,5 @@
 {
   "name": "my-api",
-  "version": "1.4.0",
+  "version": "1.4.1",
   "lockfileVersion": 3,
   "requires": true,
`,
  },
  { file: "docs/flow.png", operation: "created", patch: null, skippedReason: "binary" },
];

export const RESET_ANSWER = `People can now reset their password at \`/reset\`.

- The link works **once** and for one hour.
- An unknown address gets the same answer as a known one.

| Route | What it does |
| --- | --- |
| \`POST /reset\` | Sends the link |
| \`POST /reset/:id\` | Changes the password |

The message goes with an attachment, so *Plain text, with no pictures* is not met. See the [guide of the mailer](https://example.com/mailer).`;

/** As many steps as the interface has to handle well: chains of five. */
export function largePlan(count: number): PlannedStep[] {
  return Array.from({ length: count }, (_, index) => ({
    title: `Move module ${index + 1} to the new interface`,
    description: "",
    kind: "asked",
    scope: [`src/module-${index + 1}/**`],
    dependsOn: index % 5 === 0 ? [] : [index],
    criteria: [{ text: "The tests of the module pass", evidence: "42 tests" }],
    files: [
      {
        file: `src/module-${index + 1}/index.ts`,
        operation: "modified",
        patch: `--- a/src/module-${index + 1}/index.ts
+++ b/src/module-${index + 1}/index.ts
@@ -1,1 +1,2 @@
-export * from "./old.ts";
+export * from "./new.ts";
+export type * from "./types.ts";
`,
      },
    ],
  }));
}

/** `text` is the prompt. A quote that is not there falls back to all of it. */
export function toSteps(
  planId: string,
  text: string,
  plan: readonly PlannedStep[],
  status: StepView["status"],
): StepView[] {
  const idOf = (ordinal: number) => `${planId}-step-${ordinal}`;
  return plan.map((step, index) => {
    const id = idOf(index + 1);
    const start = step.quote ? text.indexOf(step.quote) : -1;
    const end = start + (step.quote?.length ?? 0);
    const quote = start === -1 ? { start: 0, end: text.length } : { start, end };
    return {
      id,
      planId,
      ordinal: index + 1,
      title: step.title,
      description: step.description,
      kind: step.kind,
      reason: step.reason ?? null,
      quote: step.kind === "inferred" ? null : quote,
      scope: step.scope,
      status,
      dependsOn: step.dependsOn.map((other) => (typeof other === "number" ? idOf(other) : other)),
      criteria: step.criteria.map((criterion, position) => ({
        id: `${id}-criterion-${position + 1}`,
        text: criterion.text,
        met: null,
        evidence: null,
      })),
      startedAt: null,
      finishedAt: null,
    };
  });
}

/** What is stored about a change, and what the page asks for later. */
export function toChange(
  id: string,
  stepId: string | null,
  { file, operation, patch, skippedReason = null, outOfScope = false }: File,
): { view: ChangeView; content: ChangeContent } {
  const count = (sign: string) =>
    patch?.split("\n").filter((line, index) => index > 1 && line.startsWith(sign)).length ?? null;
  return {
    view: {
      id,
      stepId,
      file,
      operation,
      added: count("+"),
      removed: count("-"),
      outOfScope,
      reviewed: false,
      undone: false,
      skippedReason,
      createdAt: Date.now(),
    },
    content: { patch, before: null, after: null, skippedReason },
  };
}
