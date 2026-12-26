import { MAX_ATTEMPTS, MAX_CHECK_MINUTES } from "@trama/core/protocol";
import { z } from "zod";

/**
 * How the user wants a project to be checked. It is only in the settings of the app: a command that
 * came from the repository would run whatever its author wants.
 */
export const ProjectChecks = z.object({
  command: z.string(),
  /** A command that takes longer is stopped. */
  minutes: z.number().int().min(1).max(MAX_CHECK_MINUTES),
  /** Whether Trama sends a failure to Claude by itself, and how many times in a row. */
  sends: z.boolean(),
  attempts: z.number().int().min(1).max(MAX_ATTEMPTS),
});
export type ProjectChecks = z.infer<typeof ProjectChecks>;

export const NO_CHECKS: ProjectChecks = { command: "", minutes: 10, sends: false, attempts: 3 };
