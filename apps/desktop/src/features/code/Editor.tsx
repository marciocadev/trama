import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useController } from "../../app/controller.ts";
import { type Project, problemOf } from "../../app/project.ts";
import { Loading } from "../../ui/Centered.tsx";
import { Note } from "../../ui/Note.tsx";
import type { LineMark } from "./authors.ts";
import type { Place, Reader } from "./monaco.ts";

/** Where the user was in each file, while the app is open. */
const places = new WeakMap<Project, Map<string, Place>>();

function placesOf(project: Project): Map<string, Place> {
  const known = places.get(project) ?? new Map<string, Place>();
  places.set(project, known);
  return known;
}

/**
 * The code of one file. `onReader` says where to ask for the line on screen, and `onChoose` tells
 * where the user put the cursor. Both have to stay the same function.
 */
export function Editor({
  project,
  file,
  text,
  marks,
  goTo,
  onReader,
  onChoose,
}: {
  project: Project;
  file: string;
  text: string;
  marks: readonly LineMark[];
  /** A line to go to, once. */
  goTo: number | null;
  onReader: (reader: Reader | null) => void;
  onChoose: (line: number | null) => void;
}) {
  const controller = useController();
  const host = useRef<HTMLDivElement>(null);
  const [reader, setReader] = useState<Reader | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let created: Reader | null = null;
    let current = true;
    import("./monaco.ts")
      .then(({ createReader }) => {
        if (!current || !host.current) return;
        created = createReader(host.current, onChoose);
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

  // After the file is on screen.
  useLayoutEffect(() => {
    if (!reader || goTo === null) return;
    reader.goTo(goTo);
    controller.changeCode({ line: null });
  }, [reader, controller, goTo]);

  if (problem !== null) return <Note>The code did not open. {problem}</Note>;
  return (
    <>
      <div ref={host} className="absolute inset-0 select-text" />
      {!reader && <Loading after={200} />}
    </>
  );
}
