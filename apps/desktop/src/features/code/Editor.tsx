import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useCode, useCommentsState, useController } from "../../app/controller.ts";
import { type Project, problemOf } from "../../app/project.ts";
import type { Placed } from "../../lib/comments.ts";
import { Loading } from "../../ui/Centered.tsx";
import { Note } from "../../ui/Note.tsx";
import { CommentBox } from "../comments/CommentBox.tsx";
import type { LineMark } from "./authors.ts";
import type { Place, Reader, Selected } from "./monaco.ts";

/** Where the user was in each file, while the app is open. */
const places = new WeakMap<Project, Map<string, Place>>();

function placesOf(project: Project): Map<string, Place> {
  const known = places.get(project) ?? new Map<string, Place>();
  places.set(project, known);
  return known;
}

const NO_ROOMS: ReadonlyMap<string, HTMLElement> = new Map();

/**
 * The code of one file. `onReader` says where to ask for the line on screen, `onChoose` tells where
 * the user put the cursor, and `onComment` the lines that they want to write about. The first two
 * have to stay the same function.
 */
export function Editor({
  project,
  file,
  text,
  marks,
  comments,
  isWanted,
  goTo,
  onReader,
  onChoose,
  onComment,
}: {
  project: Project;
  file: string;
  text: string;
  marks: readonly LineMark[];
  /** The ones to show between the lines. */
  comments: readonly Placed[];
  /** Whether it is the file that the user chose, and not the one before it. */
  isWanted: boolean;
  /** A line to go to, once. */
  goTo: number | null;
  onReader: (reader: Reader | null) => void;
  onChoose: (line: number | null) => void;
  onComment: (selected: Selected) => void;
}) {
  const controller = useController();
  const host = useRef<HTMLDivElement>(null);
  const [reader, setReader] = useState<Reader | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [rooms, setRooms] = useState(NO_ROOMS);
  const wanted = useCommentsState((state) => state.wanted);
  const { focus } = useCode();
  const comment = useRef(onComment);
  comment.current = onComment;

  useEffect(() => {
    let created: Reader | null = null;
    let current = true;
    import("./monaco.ts")
      .then(({ createReader }) => {
        if (!current || !host.current) return;
        created = createReader(host.current, onChoose, (selected) => comment.current(selected));
        setReader(created);
        onReader(created);
      })
      .catch((reason: unknown) => current && setProblem(problemOf(reason).message));
    return () => {
      current = false;
      const last = created?.place();
      if (last) placesOf(project).set(last.file, last.place);
      created?.dispose();
      setReader(null);
      onReader(null);
    };
  }, [project, onReader, onChoose]);

  useLayoutEffect(() => {
    if (!reader) return;
    const known = placesOf(project);
    const last = reader.place();
    if (last) known.set(last.file, last.place);
    reader.show(file, text, known.get(file) ?? null);
  }, [reader, project, file, text]);

  useLayoutEffect(() => {
    reader?.mark(marks);
  }, [reader, marks]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another file starts without rooms
  useLayoutEffect(() => {
    if (!reader) return;
    setRooms(
      reader.hold(
        comments.map(({ comment, place }) => ({ id: comment.id, ...(place ?? comment) })),
      ),
    );
  }, [reader, file, comments]);

  // After the file is on screen.
  useLayoutEffect(() => {
    if (!reader || goTo === null) return;
    reader.goTo(goTo);
    controller.changeCode({ line: null });
  }, [reader, controller, goTo]);

  // After the explorer, which takes the focus back from the box of the search.
  useEffect(() => {
    if (!reader || !isWanted || focus !== "code") return;
    reader.focus();
    controller.changeCode({ focus: null });
  }, [reader, controller, isWanted, focus]);

  if (problem !== null) return <Note>The code did not open. {problem}</Note>;
  return (
    <>
      <div ref={host} className="absolute inset-0 select-text" />
      {!reader && <Loading after={200} />}
      {comments.map(({ comment, place }) => {
        const room = reader && rooms.get(comment.id);
        return (
          room &&
          createPortal(
            <div className="py-2 pr-3 font-sans text-base">
              <CommentBox
                comment={comment}
                isLost={place === null}
                isWanted={wanted === comment.id}
                onFocus={() => reader.reveal(comment.id)}
                onDone={() => reader.focus()}
              />
            </div>,
            room,
            comment.id,
          )
        );
      })}
    </>
  );
}
