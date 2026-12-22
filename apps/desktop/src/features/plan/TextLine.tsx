import { type KeyboardEvent, useLayoutEffect, useRef } from "react";

/** A text box of one line that grows. Enter sends and Shift+Enter breaks the line. */
export function TextLine({
  label,
  value,
  onChange,
  onSend,
  onLeave,
  autoFocus = false,
}: {
  label: string;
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: the height depends on the text
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "0";
    const border = element.offsetHeight - element.clientHeight;
    element.style.height = `${element.scrollHeight + border}px`;
  }, [value]);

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
      aria-label={label}
      placeholder={label}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      className="block max-h-[30vh] min-w-0 flex-1 resize-none overflow-y-auto rounded-panel border border-line bg-raised px-3.5 py-[6px] leading-[18px] select-text focus:border-ink-3 focus:outline-none"
    />
  );
}
