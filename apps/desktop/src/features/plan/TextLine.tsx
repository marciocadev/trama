import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { useFitHeight } from "../../ui/useFitHeight.ts";

/** A text box of one line that grows. Enter sends and Shift+Enter breaks the line. */
export function TextLine({
  label,
  name = label,
  value,
  onChange,
  onSend,
  onLeave,
  autoFocus = false,
}: {
  label: string;
  /** For screen readers, when the label does not say it all. */
  name?: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onLeave?: () => void;
  autoFocus?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it appears
  useLayoutEffect(() => {
    if (autoFocus) input.current?.focus();
  }, []);
  useFitHeight(input, value);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      // With Ctrl it would otherwise reach the shortcut that approves the plan.
      event.preventDefault();
      event.stopPropagation();
      onSend();
    } else if (event.key === "Escape" && onLeave) {
      event.preventDefault();
      event.stopPropagation();
      onLeave();
    }
  };
  return (
    <textarea
      ref={input}
      rows={1}
      value={value}
      aria-label={name}
      placeholder={label}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      className="block max-h-[30vh] min-w-0 flex-1 resize-none overflow-y-auto rounded-panel border border-line bg-raised px-3.5 py-[6px] leading-[18px] select-text focus:border-ink-3 focus:outline-none"
    />
  );
}
