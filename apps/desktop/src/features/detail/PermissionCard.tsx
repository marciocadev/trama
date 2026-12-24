import type { PermissionView, PromptGraph } from "@trama/core/protocol";
import { ArrowDown, ShieldQuestionMark, TriangleAlert } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useController } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { Diff } from "./Diff.tsx";
import { SKIPPED } from "./DiffView.tsx";
import { revealHidden } from "./diff.ts";

/** What Claude wants to do and may not do alone. One request at a time, oldest first. */
export function PermissionCard({ prompt }: { prompt: PromptGraph }) {
  const { permissions } = prompt;
  const [request] = permissions;
  return (
    <>
      <p role="status" className="sr-only">
        {request && "Claude is waiting for your permission"}
      </p>
      {request && (
        <Request
          key={request.id}
          request={request}
          others={permissions.length - 1}
          note={whyInAuto(prompt)}
        />
      )}
    </>
  );
}

/** Why a command asks, although the user left commands to Claude Code. */
function whyInAuto({ chosen, auto }: PromptGraph): string | null {
  if (!chosen?.auto) return null;
  if (auto === null) return "Auto starts with the first step that you approve.";
  return auto
    ? "Claude Code did not approve this one by itself."
    : "Auto mode is not available for this prompt, so Trama asks.";
}

function Request({
  request,
  others,
  note,
}: {
  request: PermissionView;
  others: number;
  note: string | null;
}) {
  const controller = useController();
  const [answered, setAnswered] = useState(false);
  const { toolName, input, edit } = request;
  const answer = async (allow: boolean) => {
    setAnswered(true);
    await controller.answerPermission(request.id, allow);
    // The card leaves when the request does. If the answer failed, it can be given again.
    setAnswered(false);
  };
  const isCommand = ["Bash", "PowerShell"].includes(toolName) && typeof input.command === "string";
  return (
    <section
      aria-label="Permission request"
      className="absolute inset-x-4 bottom-4 z-20 mx-auto flex max-h-[calc(100%-32px)] max-w-[680px] flex-col rounded-panel border border-line bg-raised shadow-float"
    >
      <header className="flex items-start gap-2.5 px-4 pt-3.5 pb-2.5">
        <ShieldQuestionMark
          size={16}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-inferred"
        />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">
            {isCommand
              ? "Claude wants to run a command"
              : edit
                ? "Claude wants to change a file"
                : `Claude wants to use ${toolName}`}
          </h2>
          {isCommand && typeof input.description === "string" && (
            <p className="mt-0.5 text-small break-words text-ink-3">
              Claude says: {revealHidden(input.description)}
            </p>
          )}
          {!edit && note && <p className="mt-0.5 text-small text-ink-3">{note}</p>}
          {edit && (
            <p className="mt-0.5 font-mono text-small break-all text-ink-2 select-text">
              {revealHidden(edit.file)}
              {edit.outOfScope && (
                <span className="flex items-center gap-1 font-sans text-alert">
                  <TriangleAlert size={12} aria-hidden="true" />
                  Outside the scope of the step
                </span>
              )}
            </p>
          )}
        </div>
        {others > 0 && <span className="text-small text-ink-3">{others} more after this</span>}
      </header>
      <Whole>
        {isCommand ? (
          <Text>{String(input.command)}</Text>
        ) : edit?.patch ? (
          <Diff patch={edit.patch} />
        ) : edit?.skippedReason ? (
          <p className="px-4 py-3 text-ink-2">
            {SKIPPED[edit.skippedReason]} The change cannot be shown here.
          </p>
        ) : (
          <Text>{JSON.stringify(input, null, 2)}</Text>
        )}
      </Whole>
      <footer className="flex items-center justify-end gap-2 px-4 py-3">
        <Pill disabled={answered} onClick={() => void answer(false)}>
          Deny
        </Pill>
        <Pill disabled={answered} onClick={() => void answer(true)}>
          Allow once
        </Pill>
      </footer>
    </section>
  );
}

function Text({ children }: { children: string }) {
  return (
    <pre className="px-4 py-3 font-mono text-small whitespace-pre-wrap [overflow-wrap:anywhere] select-text">
      {revealHidden(children)}
    </pre>
  );
}

/** Scrolls when the content does not fit, and says so until the end was on screen. */
function Whole({ children }: { children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const element = area.current;
    if (element) setMore(element.scrollHeight - element.clientHeight - element.scrollTop > 4);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `measure` only reads the element
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="relative flex min-h-0 flex-col border-y border-line-soft bg-page-b">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard has to reach what scrolls */}
      <div ref={area} tabIndex={0} onScroll={measure} className="overflow-y-auto">
        {children}
      </div>
      {more && (
        <button
          type="button"
          onClick={() => area.current?.scrollBy({ top: area.current.clientHeight - 40 })}
          className="flex items-center justify-center gap-1.5 border-t border-line-soft py-1.5 text-small text-inferred hover:bg-fill-hover"
        >
          <ArrowDown size={12} aria-hidden="true" />
          There is more below
        </button>
      )}
    </div>
  );
}
