import { useLayoutEffect, useRef } from "react";

/** Makes a text box as tall as its text. Its `max-height` still counts. */
export function useFitHeight(input: { current: HTMLTextAreaElement | null }, text: string): void {
  const before = useRef<string | null>(null);
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    // To measure it means to lay out again whatever is around, which may be a diff of thousands of
    // lines. There is no need when the user only adds letters and they still fit.
    const isLonger = before.current !== null && text.startsWith(before.current);
    before.current = text;
    if (isLonger && element.scrollHeight <= element.clientHeight) return;
    element.style.height = "0";
    const border = element.offsetHeight - element.clientHeight;
    element.style.height = `${element.scrollHeight + border}px`;
  }, [input, text]);
}
