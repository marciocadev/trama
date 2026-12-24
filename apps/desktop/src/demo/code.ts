import { parseDiff } from "../features/detail/diff.ts";

/** The text of the files before the prompts of the demonstration that change them. */
export const CODE: Readonly<Record<string, string>> = {
  "package.json": `{
  "name": "my-api",
  "version": "1.4.0",
  "type": "module",
  "scripts": {
    "dev": "node --watch src/server.ts",
    "test": "node --test"
  },
  "dependencies": {
    "fastify": "^5.6.0",
    "nodemailer": "^7.0.0",
    "zod": "^4.1.0"
  }
}
`,
  "package-lock.json": `{
  "name": "my-api",
  "version": "1.4.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {}
}
`,
  "README.md": `# my-api

The API of a small shop: orders, a cart and the pages of the people who run it.

\`\`\`bash
npm install
npm run dev
\`\`\`

The settings come from the environment. See \`src/config.ts\`.
`,
  "src/auth.ts": `import type { FastifyRequest } from "fastify";
import { config } from "./config.ts";

/** Whether the request comes from someone who runs the shop. */
export function isAdmin(request: FastifyRequest): boolean {
  return request.headers.authorization === \`Bearer \${config.adminKey}\`;
}
`,
  "src/config.ts": `import { z } from "zod";

const Config = z.object({
  port: z.coerce.number().int().default(3000),
  adminKey: z.string().min(32),
  mailServer: z.url(),
});

export const config = Config.parse({
  port: process.env.PORT,
  adminKey: process.env.ADMIN_KEY,
  mailServer: process.env.MAIL_SERVER,
});
`,
  "src/mailer.ts": `import { createTransport } from "nodemailer";
import { config } from "./config.ts";

const transport = createTransport(config.mailServer);

export type Message = { to: string; subject: string; text: string };

/** Tries three times, and waits longer each time. */
export async function send(message: Message): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await transport.sendMail(message);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}
`,
  "src/routes/admin.ts": `import type { FastifyInstance } from "fastify";
import { isAdmin } from "../auth.ts";
import { listOrders } from "./orders.ts";

export function adminRoutes(app: FastifyInstance): void {
  app.get("/admin/orders", async (request, reply) => {
    if (!isAdmin(request)) return reply.code(401).send();
    return listOrders();
  });
}
`,
  "src/routes/cart.ts": `import type { FastifyInstance } from "fastify";

type Line = { product: string; price: number; quantity: number };

/** In cents, so that nothing is lost when prices are added. */
export function totalOf(lines: readonly Line[]): number {
  return lines.reduce((sum, { price, quantity }) => sum + price * quantity, 0);
}

export function cartRoutes(app: FastifyInstance): void {
  app.post<{ Body: Line[] }>("/cart/total", ({ body }) => ({ total: totalOf(body) }));
}
`,
  "src/routes/health.ts": `import type { FastifyInstance } from "fastify";

export function healthRoute(app: FastifyInstance): void {
  app.get("/health", () => ({ ok: true }));
}
`,
  "src/routes/orders.ts": `import type { FastifyInstance } from "fastify";

export type Order = { id: string; total: number; paidAt: Date | null };

const orders = new Map<string, Order>();

export const listOrders = (): Order[] => [...orders.values()];

export function orderRoutes(app: FastifyInstance): void {
  app.get<{ Params: { id: string } }>("/orders/:id", ({ params }, reply) => {
    const order = orders.get(params.id);
    return order ?? reply.code(404).send({ error: "There is no such order" });
  });
}
`,
  "src/server.ts": `import fastify from "fastify";
import { config } from "./config.ts";
import { adminRoutes } from "./routes/admin.ts";
import { cartRoutes } from "./routes/cart.ts";
import { healthRoute } from "./routes/health.ts";
import { orderRoutes } from "./routes/orders.ts";

const app = fastify({ logger: true });

adminRoutes(app);
cartRoutes(app);
healthRoute(app);
orderRoutes(app);

await app.listen({ port: config.port });
`,
  "test/cart.test.ts": `import { equal } from "node:assert/strict";
import { test } from "node:test";
import { totalOf } from "../src/routes/cart.ts";

test("adds the price of each line", () => {
  equal(totalOf([{ product: "tea", price: 450, quantity: 2 }]), 900);
});

test("an empty cart costs nothing", () => {
  equal(totalOf([]), 0);
});
`,
  "test/orders.test.ts": `import { deepEqual } from "node:assert/strict";
import { test } from "node:test";
import { listOrders } from "../src/routes/orders.ts";

test("starts without orders", () => {
  deepEqual(listOrders(), []);
});
`,
};

/**
 * Enough for the demonstration. A change to a file that starts empty here shows its own lines only,
 * and what the patch expects does not have to be there: `before` has it.
 */
export function applyPatch(text: string, patch: string): { before: string; after: string } {
  const lines = text.split("\n");
  const [before, after]: [string[], string[]] = [[], []];
  let next = 0;
  for (const line of parseDiff(patch)) {
    if (line.kind === "hunk") {
      const start = Math.max(Number(/-(\d+)/.exec(line.text)?.[1]) - 1, 0);
      if (start > next) for (const side of [before, after]) side.push(...lines.slice(next, start));
      next = Math.max(start, next);
    } else if (line.kind === "added") after.push(line.text);
    else if (line.kind !== "note") {
      before.push(line.text);
      if (line.kind === "same") after.push(line.text);
      next += 1;
    }
  }
  const rest = lines.slice(next);
  return { before: [...before, ...rest].join("\n"), after: [...after, ...rest].join("\n") };
}

/** A line that the person wrote after the prompts, so that the demonstration has one. */
export function withOwnLine(file: string, text: string): string {
  if (file !== "src/routes/reset.ts") return text;
  const place = '  app.post("/reset", { preHandler';
  return text.replace(place, `  // The answer is the same when nobody has this address.\n${place}`);
}
