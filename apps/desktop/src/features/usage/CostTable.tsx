import type { ModelShare } from "@trama/core/protocol";
import { Fragment } from "react";
import { COLUMNS } from "./UsageTable.tsx";
import { fullCount, price, shortCount } from "./words.ts";

/** What each type of token cost, by model. Without a known price, only the tokens are there. */
export function CostTable({ models }: { models: readonly ModelShare[] }) {
  return (
    <table
      aria-label="Estimated cost by type of token"
      className="w-full text-small tabular-nums select-text"
    >
      <thead className="text-label text-ink-3">
        <tr>
          <th scope="col" className="pb-1 text-left font-normal">
            Model
          </th>
          <th scope="col" className="pb-1 pl-2 text-right font-normal">
            Tokens
          </th>
          <th scope="col" className="pb-1 pl-2 text-right font-normal">
            Estimated cost
          </th>
        </tr>
      </thead>
      <tbody>
        {models.map((model) => (
          <Fragment key={model.name}>
            <tr className="border-t border-line-soft">
              <th
                scope="row"
                colSpan={2}
                className="pt-1 text-left font-normal [overflow-wrap:anywhere]"
              >
                {model.name}
              </th>
              <td className="pt-1 pl-2 text-right whitespace-nowrap">
                {model.cost === null ? "no price" : price(model.cost)}
              </td>
            </tr>
            {COLUMNS.filter(({ key }) => model[key] > 0).map(({ key, label }) => (
              <tr key={key} className="text-ink-2 last:[&>*]:pb-1">
                <th scope="row" className="py-0.5 pl-3 text-left font-normal">
                  {label}
                </th>
                <td title={fullCount(model[key])} className="py-0.5 pl-2 text-right">
                  {shortCount(model[key])}
                </td>
                <td className="py-0.5 pl-2 text-right whitespace-nowrap">
                  {model.costs && price(model.costs[key])}
                </td>
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
