import { useEffect, useState } from "react";
import { useApp, useProject } from "../../app/controller.ts";
import { reportError } from "../../app/project.ts";

/** Text after an `@` that the user is typing: where it starts and what it says. */
export type Mention = { start: number; query: string };

export function mentionAt(text: string, caret: number): Mention | null {
  const query = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[1];
  return query === undefined ? null : { start: caret - query.length - 1, query };
}

const DELAY_MS = 80;
const SHOWN = 8;

/** Files of the project that match, best first. Null while there is nothing to show. */
export function useFiles(query: string | null, shown = SHOWN): string[] | null {
  const { project } = useApp();
  const { connection } = useProject();
  const [found, setFound] = useState<{ query: string; files: string[] } | null>(null);
  const active = query !== null && project !== null && connection === "ready";

  useEffect(() => {
    if (!active) {
      setFound(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      project
        .searchFiles(query)
        .then((files) => !stale && setFound({ query, files: files.slice(0, shown) }))
        .catch(reportError);
    }, DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [active, project, query, shown]);

  return active ? (found?.files ?? null) : null;
}
