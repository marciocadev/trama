import { type ReactNode, useEffect, useState } from "react";

/** Something short in the middle of an empty tab. */
export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center p-6 pb-24">
      {children}
    </div>
  );
}

/** `after` milliseconds without an answer. What is quick would only blink. */
export function Loading({ after = 0 }: { after?: number }) {
  const [late, setLate] = useState(after === 0);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), after);
    return () => clearTimeout(timer);
  }, [after]);
  if (!late) return null;
  return (
    <Centered>
      <p role="status" className="animate-breathe text-ink-3">
        Loading…
      </p>
    </Centered>
  );
}
