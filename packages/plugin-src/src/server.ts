import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  CriterionResult,
  currentPlans,
  type Db,
  findProject,
  finishStep,
  getPlan,
  markDelivered,
  openProjectDb,
  PlanProposal,
  proposePlan,
  RuleError,
  relatedSteps,
  reportPlan,
  startStep,
} from "@trama/core";
import { z } from "zod";
import { nextFor } from "./next.ts";
import { pollUntil } from "./wait.ts";

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;
type Times = { pollMs: number; progressMs: number; waitLimitMs: number };

const TIMES: Times = {
  pollMs: 1_000,
  progressMs: 15_000,
  // Claude Code stops an idle stdio call after 30 minutes.
  waitLimitMs: 25 * 60_000,
};

/** The tools Claude can call. None of them approves, rejects or reviews: only the user does. */
export function createServer(options: {
  version: string;
  projectDir: string;
  times?: Times;
}): McpServer {
  const server = new McpServer({ name: "trama", version: options.version });
  const times = options.times ?? TIMES;
  const session_id = z.string().describe("The Trama session_id you received");
  const withProject = (work: (db: Db) => unknown) => runInProject(options.projectDir, work);

  server.registerTool(
    "plan_get",
    {
      description:
        "Returns the plans of the current prompt with the ids of their steps, and earlier steps of the project that seem related to it.",
      inputSchema: { session_id },
      annotations: { readOnlyHint: true },
    },
    (input) =>
      withProject((db) => ({
        plans: currentPlans(db, input.session_id),
        related_steps: relatedSteps(db, input.session_id),
      })),
  );

  server.registerTool(
    "plan_propose",
    {
      description:
        "Proposes the steps for the current prompt and waits until the user decides in the Trama app. This can take many minutes.",
      inputSchema: PlanProposal,
    },
    (input, extra) =>
      withProject((db) => waitForDecision(db, proposePlan(db, input), extra, times)),
  );

  server.registerTool(
    "plan_wait",
    {
      description: "Goes back to waiting for a plan that is still pending.",
      inputSchema: { session_id, plan_id: z.string() },
    },
    (input, extra) => withProject((db) => waitForDecision(db, input.plan_id, extra, times)),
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
      description:
        "Finishes the active step, or a constraint, with the evidence for each of its criteria. Report honestly: a criterion that was not met marks the step as failed.",
      inputSchema: {
        session_id,
        step_id: z.string(),
        criteria: z.array(CriterionResult).default([]),
      },
    },
    (input) =>
      withProject((db) => ({
        step_id: input.step_id,
        status: finishStep(db, input.session_id, input.step_id, input.criteria),
      })),
  );

  return server;
}

async function waitForDecision(
  db: Db,
  planId: string,
  extra: Extra,
  times: Times,
): Promise<unknown> {
  const startedAt = Date.now();
  let reportedAt = startedAt;
  const decided = await pollUntil(
    () => (getPlan(db, planId).status === "pending" ? null : reportPlan(db, planId)),
    {
      everyMs: times.pollMs,
      limitMs: times.waitLimitMs,
      signal: extra.signal,
      onTick: () => {
        if (Date.now() - reportedAt < times.progressMs) return;
        reportedAt = Date.now();
        void reportProgress(extra, Math.round((reportedAt - startedAt) / 1000));
      },
    },
  );
  if (!decided) {
    const waiting = reportPlan(db, planId);
    return { plan_id: planId, status: "pending", next: nextFor(db, waiting) };
  }
  markDelivered(db, planId);
  return { ...decided, next: nextFor(db, decided) };
}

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
async function runInProject(projectDir: string, work: (db: Db) => unknown) {
  let db: Db | null = null;
  try {
    const root = findProject(projectDir);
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
