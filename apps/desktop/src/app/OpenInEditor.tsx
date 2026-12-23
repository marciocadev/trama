import { SquarePen } from "lucide-react";
import { useEffect, useState } from "react";
import { Pill } from "../ui/Button.tsx";
import { type FileToOpen, useApp, useController } from "./controller.ts";
import { problemOf } from "./project.ts";

/** Opens a file in the editor of the user. It is off, and says why, when the file is not there. */
export function OpenInEditor({
  file,
  version,
  target,
}: {
  file: string;
  /** When it changes, the file may be gone or back. */
  version: string;
  /** Asked at the click, because the place in the file moves. */
  target: () => FileToOpen;
}) {
  const controller = useController();
  const project = useApp((state) => state.project);
  const editor = useApp((state) => state.settings.editor);
  const [problem, setProblem] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new change may have deleted the file
  useEffect(() => {
    if (!project) return;
    let current = true;
    const check = () =>
      controller.backend.checkFile(project.root, file).then(
        () => current && setProblem(null),
        (reason: unknown) => current && setProblem(problemOf(reason).message),
      );
    void check();
    // The user may delete the file, or bring it back, in another window.
    window.addEventListener("focus", check);
    return () => {
      current = false;
      window.removeEventListener("focus", check);
    };
  }, [controller, project, file, version]);
  return (
    <Pill
      disabled={problem !== null}
      title={problem ?? `Open in ${editor?.name ?? "editor"}`}
      className="shrink-0"
      onClick={() => void controller.openInEditor(target())}
    >
      <SquarePen size={14} aria-hidden="true" />
      <span className="@max-[600px]:sr-only">Open in editor</span>
    </Pill>
  );
}
