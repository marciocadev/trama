/** Vocabulary shared by every part of Trama. No Node imports: the interface uses it too. */
import { z } from "zod";

export const PromptStatus = z.enum([
  "queued",
  "reading",
  "awaiting_approval",
  "running",
  "done",
  "answered",
  "rejected",
  "interrupted",
  "failed",
]);
export type PromptStatus = z.infer<typeof PromptStatus>;

export const PlanStatus = z.enum(["pending", "approved", "changes_requested", "rejected"]);
export type PlanStatus = z.infer<typeof PlanStatus>;

export const StepStatus = z.enum(["proposed", "approved", "running", "done", "skipped", "failed"]);
export type StepStatus = z.infer<typeof StepStatus>;

export const StepKind = z.enum(["asked", "inferred", "constraint"]);
export type StepKind = z.infer<typeof StepKind>;

export const PermissionStatus = z.enum(["pending", "allowed", "denied", "expired"]);
export type PermissionStatus = z.infer<typeof PermissionStatus>;

/** The levels that `claude --effort` accepts, from the least to the most. */
export const Effort = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof Effort>;

/** "Opus 4.6" for `claude-opus-4-6[1m]`. A name of another form is shown as it is. */
export function modelName(id: string): string {
  const [, family = "", major, minor] =
    /claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? [];
  if (!major) return id;
  return `${family[0]?.toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
}

/**
 * Where a tool of an MCP server comes from, as Claude Code writes it: `mcp__github__create_issue`.
 * Null for the other tools. A name with more `__` may split in the wrong place, so it is only shown.
 */
export function mcpTool(name: string): { server: string; tool: string } | null {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  return server && tool ? { server, tool } : null;
}

export const Operation = z.enum(["created", "modified", "deleted"]);
export type Operation = z.infer<typeof Operation>;

/** Why the text of a changed file was not stored. */
export const SkippedReason = z.enum([
  "sensitive",
  "binary",
  "too_large",
  "too_many",
  "unknown",
  "imported",
]);
export type SkippedReason = z.infer<typeof SkippedReason>;

export const Failure = z.object({
  code: z.enum([
    "claude_missing",
    "logged_out",
    "usage_limit",
    "plugin_not_loaded",
    "claude_error",
  ]),
  message: z.string(),
});
export type Failure = z.infer<typeof Failure>;

export const ProposedStep = z.object({
  ref: z.string().min(1).describe('Local key, e.g. "auth-route"'),
  title: z.string().min(1).max(80),
  description: z.string(),
  kind: StepKind,
  prompt_quote: z
    .string()
    .optional()
    .describe('Verbatim text from the prompt; required for "asked"'),
  reason: z.string().optional().describe('Required for "inferred"'),
  depends_on: z.array(z.string()).optional().describe("Refs of this plan, or ids of earlier steps"),
  scope: z
    .array(z.string().min(1))
    .optional()
    .describe("Globs of the files it may change, relative to the project. Omit only if unknown"),
  criteria: z
    .array(z.string().min(1))
    .max(8)
    .optional()
    .describe("Verifiable outcomes; every step needs at least one, also a constraint"),
});

export const PlanProposal = z.object({
  session_id: z.string(),
  summary: z.string().min(1).describe("One sentence"),
  steps: z.array(ProposedStep).min(1).max(20),
});
export type PlanProposal = z.infer<typeof PlanProposal>;

export const CriterionResult = z.object({
  id: z.string(),
  met: z.boolean(),
  evidence: z.string().min(1),
});
export type CriterionResult = z.infer<typeof CriterionResult>;

export const Decision = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approve"),
    stepIds: z.array(z.string()),
    droppedCriteria: z.array(z.string()),
  }),
  z
    .object({
      kind: z.literal("request_changes"),
      /** About the whole plan. */
      feedback: z.string().trim(),
      notes: z.array(z.object({ stepId: z.string(), text: z.string().trim().min(1) })),
    })
    .refine(({ feedback, notes }) => feedback !== "" || notes.length > 0, "Say what should change"),
  z.object({ kind: z.literal("reject") }),
]);
export type Decision = z.infer<typeof Decision>;

/** A broken rule. The message says how to correct the call. */
export class RuleError extends Error {
  override readonly name = "RuleError";
}
