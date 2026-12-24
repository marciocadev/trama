import type { PromptGraph } from "@trama/core/protocol";
import type { ReactNode } from "react";
import { isActive, useController, useProject } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { Status } from "../../ui/Status.tsx";
import { CommentsButton, NewPromptButton } from "../comments/CommentsButton.tsx";
import { ReplyBox } from "./ReplyBox.tsx";
import { ReviewBar } from "./ReviewBar.tsx";
import { stepsToReview } from "./review.ts";

/** What the user can do next with the prompt on screen. */
export function BottomBar({ prompt }: { prompt: PromptGraph }) {
  if (stepsToReview(prompt).length > 0) return <ReviewBar prompt={prompt} />;
  if (isActive(prompt.status)) return <ProgressBar prompt={prompt} />;
  return <EndBar prompt={prompt} />;
}

export function Bar({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[60px] shrink-0 items-center gap-2 border-t border-line-soft px-[18px] py-3">
      {children}
    </div>
  );
}

function ProgressBar({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const activity = useProject(({ live }) => live[prompt.id]?.activity ?? null);
  const step = prompt.steps.find(({ status }) => status === "running");
  return (
    <Bar>
      <CommentsButton prompt={prompt} />
      {step ? (
        <button
          type="button"
          title="Show this step"
          onClick={() => controller.openNode(prompt.id, step.id)}
          className="min-w-0 truncate rounded-control hover:text-ink-2"
        >
          <span className="text-ink-3">S{step.ordinal}</span> {step.title}
        </button>
      ) : (
        <Status status={prompt.status} />
      )}
      {prompt.permissions.length > 0 && <Status status={prompt.status} asks />}
      {activity && (
        <span className="min-w-0 truncate font-mono text-small text-ink-3">{activity}</span>
      )}
      <span className="flex-1" />
      {prompt.source === "app" && <Pill onClick={() => void controller.cancel()}>Cancel</Pill>}
    </Bar>
  );
}

function EndBar({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const canEdit = ["failed", "interrupted", "rejected"].includes(prompt.status);
  return (
    <Bar>
      <CommentsButton prompt={prompt} />
      {prompt.resumable ? <ReplyBox prompt={prompt} /> : <Status {...prompt} />}
      {!prompt.resumable && <span className="flex-1" />}
      {!prompt.resumable && <NewPromptButton prompt={prompt} />}
      {canEdit && (
        <Pill className="shrink-0" onClick={() => controller.editAgain(prompt)}>
          Edit and send again
        </Pill>
      )}
    </Bar>
  );
}
