import { z } from "zod";

export const PlanStatus = z.enum(["pending", "approved", "changes_requested", "rejected"]);
export type PlanStatus = z.infer<typeof PlanStatus>;

export const StepStatus = z.enum(["proposed", "approved", "running", "done", "skipped", "failed"]);
export type StepStatus = z.infer<typeof StepStatus>;

export const StepKind = z.enum(["asked", "inferred", "constraint"]);

export const PermissionStatus = z.enum(["pending", "allowed", "denied", "expired"]);
export type PermissionStatus = z.infer<typeof PermissionStatus>;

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
  scope: z.array(z.string()).optional().describe("Globs, relative to the project"),
  criteria: z.array(z.string()).max(8).optional().describe("Verifiable outcomes"),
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
  evidence: z.string(),
});
export type CriterionResult = z.infer<typeof CriterionResult>;

export type StepView = {
  id: string;
  label: string;
  title: string;
  status: StepStatus;
  scope: string[];
  criteria: { id: string; text: string; met: boolean }[];
};

export type PlanView = {
  plan_id: string;
  status: PlanStatus;
  summary: string;
  feedback: string | null;
  steps: StepView[];
};

/** An error whose message tells Claude how to correct the call. */
export class RuleError extends Error {
  override readonly name = "RuleError";
}
