import type { UsageTotal } from "@trama/core/protocol";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp, useController, useProject } from "../../app/controller.ts";
import { problemOf } from "../../app/project.ts";
import { IconButton } from "../../ui/Button.tsx";
import { useModal } from "../../ui/useModal.ts";
import { UsageTable } from "./UsageTable.tsx";
import { duration, type Period, periods, totalPrice } from "./words.ts";

/** What the prompts of the open project used together. */
export function UsageDialog() {
  const { usageOpen } = useApp();
  return usageOpen ? <ProjectUsage /> : null;
}

type Totals = { period: Period; total: UsageTotal }[];

function ProjectUsage() {
  const { showUsage, readUsage } = useController();
  const { view } = useProject();
  const dialog = useModal();
  const [read, setRead] = useState<{ totals: Totals } | { problem: string } | null>(null);
  useEffect(() => {
    Promise.all(
      periods().map(async (period) => ({ period, total: await readUsage(period.since) })),
    ).then(
      (totals) => setRead({ totals }),
      (reason: unknown) => setRead({ problem: problemOf(reason).message }),
    );
  }, [readUsage]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="usage-title"
      onClose={() => showUsage(false)}
      className="m-auto max-h-[calc(100%-48px)] w-[560px] max-w-[calc(100%-48px)] flex-col overflow-hidden rounded-panel border border-line bg-raised text-ink shadow-float backdrop:bg-page-a/70 open:flex"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-line-soft py-2 pr-2 pl-5">
        <h2 id="usage-title" className="min-w-0 truncate text-title font-semibold">
          Usage of {view?.name}
        </h2>
        <IconButton label="Close the usage" onClick={() => dialog.current?.close()}>
          <X size={16} />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-5 py-4">
        {!read && <p className="text-ink-3">Loading…</p>}
        {read && "problem" in read && <p className="text-alert select-text">{read.problem}</p>}
        {read && "totals" in read && (
          <>
            {read.totals.map(({ period, total }) => (
              <PeriodUsage key={period.title} period={period} total={total} />
            ))}
            <p className="text-small text-ink-3">
              Claude Code estimates the cost from its own list of prices. It is not a bill: with a
              subscription, you do not pay this amount.
            </p>
          </>
        )}
      </div>
    </dialog>
  );
}

function PeriodUsage({ period, total }: { period: Period; total: UsageTotal }) {
  const { models, prompts, missing, worked } = total;
  const cost = totalPrice(models);
  return (
    <section aria-label={period.title}>
      <h3 className="font-semibold">
        {period.title}
        <span className="ml-2 text-small font-normal text-ink-3">since {period.from}</span>
      </h3>
      {worked > 0 && <p className="mt-1 text-ink-2">Claude worked for {duration(worked)}.</p>}
      {prompts === 0 ? (
        <p className="mt-1 text-ink-3">No prompt said what it used.</p>
      ) : (
        <div className="mt-2">
          <UsageTable models={models} withCost />
        </div>
      )}
      {cost && <p className="mt-2 text-ink-2">Estimated cost: {cost}</p>}
      <p className="mt-1 text-small text-ink-3">
        {prompts > 0 && `${count(prompts)} counted. `}
        {missing > 0 &&
          `Trama does not know what ${missing === 1 ? "one more" : `${missing} others`} used, such as prompts of the terminal.`}
      </p>
    </section>
  );
}

const count = (prompts: number): string => `${prompts} ${prompts === 1 ? "prompt" : "prompts"}`;
