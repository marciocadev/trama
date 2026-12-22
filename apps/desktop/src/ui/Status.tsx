import type { PromptGraph } from "@trama/core/protocol";
import {
  Ban,
  CircleCheck,
  CirclePause,
  CircleX,
  Clock,
  Gauge,
  Hand,
  LoaderCircle,
  type LucideIcon,
  MessageSquare,
  ScanText,
} from "lucide-react";
import { classes } from "./classes.ts";

/** How a state looks: always an icon and a text, never only a colour. */
export type Look = { label: string; Icon: LucideIcon; tone: string; alive?: boolean };

const LOOKS: Record<PromptGraph["status"], Look> = {
  queued: { label: "Waiting for its turn", Icon: Clock, tone: "text-ink-3" },
  reading: { label: "Reading the project", Icon: ScanText, tone: "text-running", alive: true },
  awaiting_approval: { label: "Waiting for your approval", Icon: Hand, tone: "text-inferred" },
  running: { label: "Working", Icon: LoaderCircle, tone: "text-running", alive: true },
  done: { label: "Done", Icon: CircleCheck, tone: "text-done" },
  answered: { label: "Answered", Icon: MessageSquare, tone: "text-done" },
  rejected: { label: "Rejected", Icon: Ban, tone: "text-ink-3" },
  interrupted: { label: "Interrupted", Icon: CirclePause, tone: "text-ink-3" },
  failed: { label: "Failed", Icon: CircleX, tone: "text-alert" },
};
const LIMIT: Look = { label: "Usage limit reached", Icon: Gauge, tone: "text-alert" };
const ASKS: Look = { label: "Waiting for your permission", Icon: Hand, tone: "text-inferred" };

type Props = {
  status: PromptGraph["status"];
  failure?: PromptGraph["failure"];
  /** Whether Claude waits for a permission. */
  asks?: boolean;
  /** Leaves the text to screen readers and the tooltip. */
  iconOnly?: boolean;
};

export function Status({ status, failure, asks = false, iconOnly = false }: Props) {
  const look = asks ? ASKS : failure?.code === "usage_limit" ? LIMIT : LOOKS[status];
  return <StateLabel look={look} iconOnly={iconOnly} />;
}

export function StateLabel({ look, iconOnly = false }: { look: Look; iconOnly?: boolean }) {
  const { label, Icon, tone, alive } = look;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5"
      title={iconOnly ? label : undefined}
    >
      <Icon size={14} aria-hidden="true" className={classes(tone, alive && "animate-breathe")} />
      <span className={iconOnly ? "sr-only" : "text-ink-2"}>{label}</span>
    </span>
  );
}
