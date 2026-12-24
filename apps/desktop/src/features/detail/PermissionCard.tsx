import type { PermissionView, PromptGraph } from "@trama/core/protocol";
import { ArrowDown, ShieldQuestionMark, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
  const [isSaving, setSaving] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const { toolName, input, edit, rules } = request;
  const answer = async (allow: boolean, always?: string[]) => {
    setAnswered(true);
    await controller.answerPermission(request.id, allow, always);
    // The card leaves when the request does. If the answer failed, it can be given again.
    setAnswered(false);
  };
  const isCommand = ["Bash", "PowerShell"].includes(toolName) && typeof input.command === "string";
  const content = isCommand ? (
    <Text>{String(input.command)}</Text>
  ) : edit?.patch ? (
    <Diff patch={edit.patch} />
  ) : edit?.skippedReason ? (
    <p className="px-4 py-3 text-ink-2">
      {SKIPPED[edit.skippedReason]} The change cannot be shown here.
    </p>
  ) : (
    <Text>{JSON.stringify(input, null, 2)}</Text>
  );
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
      {isSaving ? (
        <Always
          rules={rules}
          disabled={answered}
          onSave={(chosen) => void answer(true, chosen)}
          onBack={() => {
            // The button that opened this is on screen again only after the next render.
            setSaving(false);
            requestAnimationFrame(() => saveButton.current?.focus());
          }}
        >
          {content}
        </Always>
      ) : (
        <>
          <Whole>{content}</Whole>
          <footer className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
            <Pill disabled={answered} onClick={() => void answer(false)}>
              Deny
            </Pill>
            {rules.length > 0 && (
              <Pill ref={saveButton} disabled={answered} onClick={() => setSaving(true)}>
                Always allow…
              </Pill>
            )}
            <Pill disabled={answered} onClick={() => void answer(true)}>
              Allow once
            </Pill>
          </footer>
        </>
      )}
    </section>
  );
}

/**
 * The whole of what would be allowed from now on, which may be much more than this command. What is
 * asked now, in `children`, comes after it: a small window has no room for both.
 */
function Always({
  children,
  rules,
  disabled,
  onSave,
  onBack,
}: {
  children: ReactNode;
  rules: readonly string[];
  disabled: boolean;
  onSave: (rules: string[]) => void;
  onBack: () => void;
}) {
  const [left, setLeft] = useState<readonly string[]>([]);
  const area = useRef<HTMLElement>(null);
  const titleId = useId();
  const chosen = rules.filter((rule) => !left.includes(rule));
  useEffect(() => area.current?.focus(), []);
  return (
    <section
      ref={area}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onBack();
      }}
      className="flex min-h-0 flex-col focus:outline-none"
    >
      <div className="px-4 pb-2.5">
        <h3 id={titleId} className="font-semibold">
          Always allow in this project
        </h3>
        <p className="mt-0.5 text-small text-ink-3">
          Claude Code stops asking for what matches, here and in a terminal.
          {rules.some((rule) => rule.includes("*")) && (
            <>
              {" "}
              <code className="font-mono">*</code> stands for any text.
            </>
          )}
        </p>
      </div>
      <Whole>
        <ul className="px-4 py-2 font-mono text-small text-ink-2">
          {rules.map((rule) => (
            <li
              key={rule}
              className="py-1 whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
            >
              {rules.length === 1 ? (
                revealHidden(rule)
              ) : (
                <label className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={chosen.includes(rule)}
                    onChange={({ target }) =>
                      setLeft(
                        target.checked ? left.filter((other) => other !== rule) : [...left, rule],
                      )
                    }
                    className="mt-0.5 size-3.5 shrink-0 accent-action"
                  />
                  {revealHidden(rule)}
                </label>
              )}
            </li>
          ))}
        </ul>
        <h4 className="border-t border-line-soft px-4 pt-2.5 text-small text-ink-3">Asked now</h4>
        {children}
      </Whole>
      <footer className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
        <p className="min-w-[180px] flex-1 text-small text-ink-3">
          Saved in <code className="font-mono">.claude/settings.local.json</code>. Take it out there
          to be asked again.
        </p>
        <Pill disabled={disabled} onClick={onBack} className="shrink-0">
          Back
        </Pill>
        <Pill
          filled
          disabled={disabled || chosen.length === 0}
          onClick={() => onSave(chosen)}
          className="shrink-0"
        >
          Always allow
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
