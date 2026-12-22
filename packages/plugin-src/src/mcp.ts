import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  CriterionResult,
  type Db,
  findProject,
  finishStep,
  getPlan,
  latestPlan,
  openProjectDb,
  PlanProposal,
  type PlanView,
  proposePlan,
  RuleError,
  startStep,
} from "@trama/core";
import { z } from "zod";
import { pollUntil } from "./wait.ts";

declare const TRAMA_VERSION: string;

const POLL_MS = 1_000;
const PROGRESS_MS = 15_000;
/** Claude Code stops an idle stdio call after 30 minutes. */
const WAIT_LIMIT_MS = 25 * 60_000;

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

const server = new McpServer({ name: "trama", version: TRAMA_VERSION });
const session_id = z.string().describe("The Trama session_id you received");

server.registerTool(
  "plan_get",
  {
    description: "Returns the plan of the current prompt, with the ids of its steps.",
    inputSchema: { session_id },
    annotations: { readOnlyHint: true },
  },
  (input) =>
    withProject(
      (db) => latestPlan(db, input.session_id) ?? { plan: null, message: "No plan yet." },
    ),
);

server.registerTool(
  "plan_propose",
  {
    description:
      "Proposes the steps for the current prompt and waits until the user decides in the Trama app. This can take many minutes.",
    inputSchema: PlanProposal,
  },
  (input, extra) => withProject((db) => waitForDecision(db, proposePlan(db, input), extra)),
);

server.registerTool(
  "plan_wait",
  {
    description: "Goes back to waiting for a plan that is still pending.",
    inputSchema: { session_id, plan_id: z.string() },
  },
  (input, extra) => withProject((db) => waitForDecision(db, input.plan_id, extra)),
);

server.registerTool(
  "step_start",
  {
    description:
      "Declares the approved step you are about to work on. Edits are blocked without it.",
    inputSchema: { session_id, step_id: z.string() },
  },
  (input) =>
    withProject((db) => {
      startStep(db, input.session_id, input.step_id);
      return { active_step_id: input.step_id };
    }),
);

server.registerTool(
  "step_finish",
  {
    description: "Finishes the active step, with the evidence for each of its criteria.",
    inputSchema: { session_id, step_id: z.string(), criteria: z.array(CriterionResult) },
  },
  (input) =>
    withProject((db) => {
      finishStep(db, input.session_id, input.step_id, input.criteria);
      return { finished_step_id: input.step_id };
    }),
);

async function waitForDecision(db: Db, planId: string, extra: Extra): Promise<unknown> {
  const startedAt = Date.now();
  let reportedAt = startedAt;
  const decided = await pollUntil<PlanView>(
    () => {
      const plan = getPlan(db, planId);
      return plan.status === "pending" ? null : plan;
    },
    {
      everyMs: POLL_MS,
      limitMs: WAIT_LIMIT_MS,
      signal: extra.signal,
      onTick: () => {
        if (Date.now() - reportedAt < PROGRESS_MS) return;
        reportedAt = Date.now();
        void reportProgress(extra, Math.round((reportedAt - startedAt) / 1000));
      },
    },
  );
  if (decided) return { ...decided, next: NEXT[decided.status] };
  return { plan_id: planId, status: "pending", next: NEXT.pending };
}

const NEXT: Record<PlanView["status"], string> = {
  approved: "Call step_start with the id of the first step, then do the work.",
  changes_requested: "Read the feedback and call plan_propose again with a revised plan.",
  rejected: "Do not change any file. Ask the user what they want instead.",
  pending: "The user has not decided yet. Call plan_wait with this plan_id.",
};

async function reportProgress(extra: Extra, seconds: number): Promise<void> {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === undefined) return;
  try {
    await extra.sendNotification({
      method: "notifications/progress",
      params: { progressToken, progress: seconds, message: "Waiting for the user in Trama" },
    });
  } catch {
    // The client went away; the abort signal ends the wait.
  }
}

/** Opens the database per call: `.trama/` may be created while the server is already running. */
async function withProject(work: (db: Db) => unknown) {
  let db: Db | null = null;
  try {
    const root = findProject(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
    if (root === null) {
      throw new RuleError(
        "Trama is off in this project. The user can type /trama:on to turn it on.",
      );
    }
    db = openProjectDb(root);
    return reply(JSON.stringify(await work(db)));
  } catch (error) {
    return { ...reply(error instanceof Error ? error.message : String(error)), isError: true };
  } finally {
    db?.close();
  }
}

function reply(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

await server.connect(new StdioServerTransport());
