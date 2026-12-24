import { Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useController } from "../../app/controller.ts";
import type { LineComment } from "../../lib/comments.ts";
import { IconButton } from "../../ui/Button.tsx";
import { TextLine } from "../plan/TextLine.tsx";
import { placeOf } from "./names.ts";

/** What the user writes about some lines. It is saved while they write. */
export function CommentBox({
  comment,
  isLost,
  isWanted = false,
  onFocus,
  onDone,
}: {
  comment: LineComment;
  /** Whether the file does not have the lines any more. */
  isLost: boolean;
  /** Takes the focus. */
  isWanted?: boolean;
  onFocus?: () => void;
  /** The keyboard goes back to where it was. */
  onDone: () => void;
}) {
  const { comments } = useController();
  const box = useRef<HTMLDivElement>(null);
  const focused = useRef(onFocus);
  focused.current = onFocus;

  useEffect(() => {
    if (!isWanted) return;
    comments.want(null);
    // An editor moves by itself, and would lose its place if the browser did it.
    box.current?.querySelector("textarea")?.focus({ preventScroll: true });
    focused.current?.();
  }, [isWanted, comments]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only hears that the focus left
    <div
      ref={box}
      className="flex items-start gap-1"
      onBlur={({ currentTarget, relatedTarget, target }) => {
        // When the whole window loses the focus, the user is still writing.
        const stays = currentTarget.contains(relatedTarget) || document.activeElement === target;
        if (!stays) comments.leave(comment.id);
      }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex">
          <TextLine
            label="What should change here?"
            name={`Comment on ${placeOf(comment)}`}
            value={comment.text}
            onChange={(text) => comments.write(comment.id, text)}
            onSend={onDone}
            onLeave={onDone}
          />
        </div>
        {isLost && (
          <p className="mt-1 text-small text-alert">
            Trama does not find these lines in the file any more. Claude gets them as they were.
          </p>
        )}
      </div>
      <IconButton
        label="Delete this comment"
        onClick={() => {
          onDone();
          comments.remove([comment.id]);
        }}
      >
        <Trash2 size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
