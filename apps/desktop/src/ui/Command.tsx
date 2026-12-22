import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton } from "./Button.tsx";

/** A command for the user to run in a terminal. */
export function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="flex w-fit max-w-full items-center gap-1 rounded-control border border-line bg-raised pl-3">
      <code className="min-w-0 py-1.5 font-mono text-small break-all text-ink select-text">
        {text}
      </code>
      <IconButton
        label={copied ? "Copied" : "Copy the command"}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </IconButton>
    </div>
  );
}
