import type { PromptGraph } from "@trama/core/protocol";
import { MessageSquare } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef } from "react";
import {
  isActive,
  useAllComments,
  useComments,
  useCommentsState,
  useController,
  useProject,
} from "../../app/controller.ts";
import type { LineComment } from "../../lib/comments.ts";
import { Pill } from "../../ui/Button.tsx";
import { revealHidden } from "../detail/diff.ts";
import { CommentBox } from "./CommentBox.tsx";
import { countComments, placeOf } from "./names.ts";

/** How many comments wait to be sent, and the list of them. Nothing when there are none. */
export function CommentsButton({ prompt }: { prompt: PromptGraph | null }) {
  const promptId = prompt?.id ?? null;
  const count = useComments(promptId).length;
  const all = useAllComments();
  const isOpen = useCommentsState((state) => state.isListOpen);
  // One that the user empties in the list stays there until they leave it.
  const comments = useMemo(
    () => all.filter((comment) => comment.promptId === promptId),
    [all, promptId],
  );
  if (count === 0 && !(isOpen && comments.length > 0)) return null;
  return <Comments prompt={prompt} comments={comments} count={count} isOpen={isOpen} />;
}

function Comments({
  prompt,
  comments,
  count,
  isOpen,
}: {
  prompt: PromptGraph | null;
  comments: readonly LineComment[];
  count: number;
  isOpen: boolean;
}) {
  const controller = useController();
  const { showList } = controller.comments;
  const places = useCommentsState((state) => state.places);
  const container = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useCheck(comments);

  useEffect(() => () => showList(false), [showList]);
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = ({ target }: PointerEvent) => {
      if (target instanceof Node && !container.current?.contains(target)) showList(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [isOpen, showList]);

  const isLost = ({ id }: LineComment) => places[id] === null;
  const lost = comments.filter(isLost).length;
  const close = () => {
    showList(false);
    button.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !isOpen) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the list
    <div ref={container} className="relative shrink-0" onKeyDown={onKeyDown}>
      <Pill
        ref={button}
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={() => showList(!isOpen)}
      >
        <MessageSquare size={14} aria-hidden="true" />
        {countComments(count)} {lost > 0 && <span className="text-alert">{lost} outdated</span>}
      </Pill>
      {isOpen && (
        <section
          id={id}
          aria-label="Comments to send"
          className="absolute bottom-full left-0 z-30 mb-2 max-h-[50vh] w-[min(460px,80vw)] overflow-y-auto rounded-panel border border-line bg-raised p-1 shadow-float"
        >
          <p className="px-2.5 pt-1.5 pb-1 text-small text-ink-3">{whenSent(prompt)}</p>
          <ul>
            {/* The list may have opened by itself because of the ones that are outdated. */}
            {comments
              .toSorted((a, b) => Number(isLost(b)) - Number(isLost(a)))
              .map((comment) => (
                <li key={comment.id} className="border-line-soft p-2.5 not-first:border-t">
                  <button
                    type="button"
                    title={`Go to ${placeOf(comment, places[comment.id])}`}
                    onClick={() => controller.showComment(comment)}
                    className="mb-2 block w-full rounded-control text-left hover:bg-fill-hover"
                  >
                    <span className="block truncate text-small text-ink-2">
                      {placeOf(comment, places[comment.id])}
                    </span>
                    <span className="mt-1 block max-h-[3lh] overflow-hidden border-l-2 border-line pl-2 font-mono text-small whitespace-pre text-ink-3">
                      {revealHidden(comment.code)}
                    </span>
                  </button>
                  <CommentBox
                    comment={comment}
                    isLost={isLost(comment)}
                    onDone={() => button.current?.focus()}
                  />
                </li>
              ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function whenSent(prompt: PromptGraph | null): string {
  if (prompt && isActive(prompt.status)) {
    return `You can send them when P${prompt.number} ends.`;
  }
  return prompt?.resumable
    ? "They go to Claude together with your reply."
    : "They go to the Prompt tab, because there is no conversation to continue.";
}

/** Reads the files of the comments again when they may have changed. */
function useCheck(comments: readonly LineComment[]): void {
  const { checkComments } = useController();
  const version = useProject((state) => state.filesVersion);
  const connection = useProject((state) => state.connection);
  // Not when the user writes: only the lines matter.
  const lines = comments.map(({ id }) => id).join();
  const current = useRef(comments);
  current.current = comments;
  // biome-ignore lint/correctness/useExhaustiveDependencies: these say when to look again
  useEffect(() => {
    const check = () => void checkComments(current.current);
    check();
    // Another program may have written to them.
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [checkComments, lines, version, connection]);
}

/** For the comments of a conversation that cannot go on, or of none. */
export function NewPromptButton({ prompt }: { prompt: PromptGraph | null }) {
  const controller = useController();
  const hasComments = useComments(prompt?.id ?? null).length > 0;
  if (!hasComments) return null;
  return (
    <Pill filled className="shrink-0" onClick={() => void controller.commentInNewPrompt(prompt)}>
      New prompt with them
    </Pill>
  );
}
