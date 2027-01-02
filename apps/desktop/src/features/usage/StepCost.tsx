import type { UsagePart } from "@trama/core/protocol";
import { CostTable } from "./CostTable.tsx";
import { ESTIMATE, price, totalPrice } from "./words.ts";

/** What one step used. */
export function StepCost({ part }: { part: UsagePart }) {
  const cost = totalPrice(part.models);
  return (
    <>
      <CostTable models={part.models} />
      {cost && (
        <p title={ESTIMATE} className="mt-2 text-small text-ink-3">
          Estimated cost: {cost}
          {part.subagents !== null && `. Subagents: ${price(part.subagents)} of it`}
        </p>
      )}
    </>
  );
}
