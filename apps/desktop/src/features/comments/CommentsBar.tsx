import type { PromptGraph } from "@trama/core/protocol";
import { isActive, useComments } from "../../app/controller.ts";
import { Status } from "../../ui/Status.tsx";
import { Bar } from "../plan/BottomBar.tsx";
import { ReplyBox } from "../plan/ReplyBox.tsx";
import { CommentsButton, NewPromptButton } from "./CommentsButton.tsx";

/** Sends the comments from the Code tab. There is no bar without them. */
export function CommentsBar({ prompt }: { prompt: PromptGraph | null }) {
  const hasComments = useComments(prompt?.id ?? null).length > 0;
  if (!hasComments) return null;
  const isBusy = prompt !== null && isActive(prompt.status);
  return (
    <Bar>
      <CommentsButton prompt={prompt} />
      {isBusy && <Status status={prompt.status} asks={prompt.permissions.length > 0} />}
      {!isBusy && prompt?.resumable && <ReplyBox prompt={prompt} />}
      {!isBusy && !prompt?.resumable && (
        <>
          <span className="flex-1" />
          <NewPromptButton prompt={prompt} />
        </>
      )}
    </Bar>
  );
}
