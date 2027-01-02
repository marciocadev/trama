import type { StepView, Usage } from "@trama/core/protocol";
import { useId } from "react";
import { useController } from "../../app/controller.ts";
import { CostParts } from "./CostParts.tsx";
import { CostTable } from "./CostTable.tsx";
import { UsageTable } from "./UsageTable.tsx";
import { addUp, duration, ESTIMATE, totalPrice } from "./words.ts";

/** What one prompt used. What is not known is left out. */
export function PromptUsage({
  promptId,
  steps,
  usage,
}: {
  promptId: string;
  steps: readonly StepView[];
  usage: Usage;
}) {
  const { worked, models, parts } = usage;
  const { showUsage } = useController();
  const cost = totalPrice(models);
  const title = useId();
  return (
    <section aria-labelledby={title} className="flex flex-col gap-2">
      <h3 id={title} className="-mb-0.5 text-label font-semibold text-ink-3">
        Usage
      </h3>
      <p className="text-ink-2">Claude worked for {duration(worked)}.</p>
      {parts.length > 0 ? (
        <CostTable models={addUp(parts)} />
      ) : (
        models.length > 0 && <UsageTable models={models} />
      )}
      <CostParts promptId={promptId} steps={steps} parts={parts} />
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-small text-ink-3">
        <span title={ESTIMATE}>{cost && `Estimated cost: ${cost}`}</span>
        <button
          type="button"
          onClick={() => showUsage(true)}
          className="rounded-control underline decoration-line underline-offset-2 hover:text-ink"
        >
          Usage of the project…
        </button>
      </p>
    </section>
  );
}
