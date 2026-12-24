import type { Usage } from "@trama/core/protocol";
import { useId } from "react";
import { useController } from "../../app/controller.ts";
import { UsageTable } from "./UsageTable.tsx";
import { duration, totalPrice } from "./words.ts";

/** What one prompt used. What is not known is left out. */
export function PromptUsage({ usage: { worked, models } }: { usage: Usage }) {
  const { showUsage } = useController();
  const cost = totalPrice(models);
  const title = useId();
  return (
    <section aria-labelledby={title} className="flex flex-col gap-2">
      <h3 id={title} className="-mb-0.5 text-label font-semibold text-ink-3">
        Usage
      </h3>
      <p className="text-ink-2">Claude worked for {duration(worked)}.</p>
      {models.length > 0 && <UsageTable models={models} />}
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-small text-ink-3">
        <span title="An estimate of Claude Code, from its own list of prices. With a subscription, you do not pay this amount.">
          {cost && `Estimated cost: ${cost}`}
        </span>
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
