import type { ModelUsage } from "@trama/core/protocol";
import { fullCount, price, shortCount } from "./words.ts";

export const COLUMNS = [
  { key: "input", label: "Input" },
  { key: "cacheRead", label: "Cache read" },
  { key: "cacheWrite", label: "Cache write" },
  { key: "output", label: "Output" },
] as const;

/** The tokens of each model. They are never added up: each column has another price. */
export function UsageTable({
  models,
  withCost = false,
}: {
  models: readonly ModelUsage[];
  withCost?: boolean;
}) {
  return (
    <table aria-label="Tokens by model" className="w-full text-small tabular-nums select-text">
      <thead className="align-bottom text-label text-ink-3">
        <tr>
          <th scope="col" className="pr-2 pb-1 text-left font-normal">
            Tokens
          </th>
          {COLUMNS.map(({ key, label }) => (
            <th key={key} scope="col" className="pb-1 pl-2 text-right font-normal">
              {label}
            </th>
          ))}
          {withCost && (
            <th scope="col" className="pb-1 pl-2 text-right font-normal">
              Estimated cost
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {models.map((model) => (
          <tr key={model.name} className="border-t border-line-soft align-baseline">
            <th scope="row" className="py-1 pr-2 text-left font-normal [overflow-wrap:anywhere]">
              {model.name}
            </th>
            {COLUMNS.map(({ key }) => (
              <td
                key={key}
                title={fullCount(model[key])}
                className="py-1 pl-2 text-right whitespace-nowrap text-ink-2"
              >
                {shortCount(model[key])}
              </td>
            ))}
            {withCost && (
              <td className="py-1 pl-2 text-right whitespace-nowrap text-ink-2">
                {model.cost === null ? "no price" : price(model.cost)}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
