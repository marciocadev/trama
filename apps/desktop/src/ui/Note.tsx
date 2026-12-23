import type { ReactNode } from "react";

/** Takes the place of code that cannot be shown, and says why. */
export function Note({ children }: { children: ReactNode }) {
  return <p className="px-[18px] py-4 text-ink-3">{children}</p>;
}
