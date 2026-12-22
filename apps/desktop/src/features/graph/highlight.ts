import { createContext, use } from "react";
import { Store, useStore } from "../../lib/store.ts";

/** Steps under the mouse or with the focus. The prompt and the graph light them up together. */
type Highlight = { stepIds: readonly string[] };

export const createHighlight = () => new Store<Highlight>({ stepIds: [] });

export const HighlightContext = createContext(createHighlight());

export function useIsHighlighted(stepId: string): boolean {
  return useStore(use(HighlightContext), ({ stepIds }) => stepIds.includes(stepId));
}

/** Event handlers for an element that stands for some steps. */
export function useHighlight(stepIds: readonly string[]): {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
} {
  const store = use(HighlightContext);
  const on = () => store.update({ stepIds });
  const off = () => store.update({ stepIds: [] });
  return { onPointerEnter: on, onPointerLeave: off, onFocus: on, onBlur: off };
}
