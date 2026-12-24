import type { FileText, PromptGraph } from "@trama/core/protocol";
import { FolderOpen, GitCompare, Lock, MessageSquarePlus, PanelRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useAllComments,
  useApp,
  useCode,
  useCommentsState,
  useController,
  useProject,
} from "../../app/controller.ts";
import { OpenInEditor } from "../../app/OpenInEditor.tsx";
import { type Project, problemOf } from "../../app/project.ts";
import { OUTSIDE_NODE } from "../../app/view.ts";
import type { Placed } from "../../lib/comments.ts";
import { IconButton, Pill } from "../../ui/Button.tsx";
import { Centered, Loading } from "../../ui/Centered.tsx";
import { Note } from "../../ui/Note.tsx";
import { CommentsBar } from "../comments/CommentsBar.tsx";
import { revealHidden } from "../detail/diff.ts";
import { OfflineNotice } from "../prompt/ProjectNotice.tsx";
import { lineMarks, type Origin, originOf } from "./authors.ts";
import { Editor } from "./Editor.tsx";
import { Explorer } from "./Explorer.tsx";
import { type FileMark, marksOf } from "./marks.ts";
import type { Reader } from "./monaco.ts";
import { nameOf } from "./tree.ts";
import { Why } from "./Why.tsx";

/** The files of the project and the code, to read. */
export function CodeTab() {
  const controller = useController();
  const project = useApp((state) => state.project);
  const connection = useProject((state) => state.connection);
  const problem = useProject((state) => state.problem);

  if (!project) {
    return (
      <Centered>
        <p className="text-ink-2">Open a project to read its code.</p>
        <Pill className="mt-4" onClick={() => void controller.pickProject()}>
          <FolderOpen size={14} aria-hidden="true" />
          Open
        </Pill>
      </Centered>
    );
  }
  if (connection === "offline") {
    return (
      <Centered>
        <OfflineNotice problem={problem} />
      </Centered>
    );
  }
  if (connection === "loading") return <Loading after={200} />;
  return <Files key={project.root} project={project} />;
}

function Files({ project }: { project: Project }) {
  const prompt = useProject(({ graphs, selectedId }) =>
    selectedId ? graphs[selectedId] : undefined,
  );
  const summary = useProject(({ prompts, selectedId }) =>
    prompts.find(({ id }) => id === selectedId),
  );
  const files = useProject((state) => state.files);
  const version = useProject((state) => state.filesVersion);
  const { file } = useCode();
  const marks = useMemo(() => marksOf(prompt), [prompt]);
  const [problem, setProblem] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the files may be others now
  useEffect(() => {
    let current = true;
    project.readFiles().then(
      () => current && setProblem(null),
      (reason: unknown) => current && setProblem(problemOf(reason).message),
    );
    return () => {
      current = false;
    };
  }, [project, version]);

  // Another program may have written to them. Trama only hears of what Claude does.
  useEffect(() => {
    const onFocus = () => project.markFilesStale();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [project]);

  return (
    <div className="absolute inset-0 flex flex-col border-t border-line-soft">
      <div className="flex min-h-0 flex-1">
        <Explorer files={files} problem={problem} prompt={prompt ?? summary} marks={marks} />
        {file === null ? (
          <div className="relative min-w-0 flex-1">
            <Centered>
              <p className="text-ink-3">Choose a file to read it.</p>
            </Centered>
          </div>
        ) : (
          <OneFile project={project} file={file} prompt={prompt} mark={marks.get(file)} />
        )}
      </div>
      {(prompt || !summary) && <CommentsBar prompt={prompt ?? null} />}
    </div>
  );
}

const SKIPPED: Partial<Record<NonNullable<FileText["skippedReason"]>, string>> = {
  sensitive: "This file may hold secrets, so Trama does not show its text.",
  binary: "This file is not text.",
  too_large: "This file is larger than 2 MB, so Trama does not show its text.",
};

type Reading = { file: string; content: FileText | null; problem: string | null };

/** The file on disk. Until the first answer about another file, it is still the one before. */
function useReading(project: Project, file: string): Reading | null {
  const version = useProject((state) => state.filesVersion);
  const [reading, setReading] = useState<Reading | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the file may have another text now
  useEffect(() => {
    let current = true;
    project.readFile(file).then(
      (content) => current && setReading({ file, content, problem: null }),
      (reason: unknown) =>
        current && setReading({ file, content: null, problem: problemOf(reason).message }),
    );
    return () => {
      current = false;
    };
  }, [project, file, version]);
  return reading;
}

function OneFile({
  project,
  file,
  prompt,
  mark,
}: {
  project: Project;
  file: string;
  prompt: PromptGraph | undefined;
  mark: FileMark | undefined;
}) {
  const controller = useController();
  const version = useProject((state) => state.filesVersion);
  const reading = useReading(project, file);
  const reader = useRef<Reader | null>(null);
  const keepReader = useCallback((next: Reader | null) => {
    reader.current = next;
  }, []);
  const { why } = useCode();
  const [line, setLine] = useState<number | null>(null);
  const content = reading?.content ?? null;
  const origin = content ? originOf(content, line) : undefined;
  const hasReasons = content !== null && content.reasons.length > 0;
  const hasCode = Boolean(content?.text);
  const name = nameOf(file);
  const isLate = reading?.file !== file;
  const code = (
    <section aria-label={file} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="@container flex h-[49px] shrink-0 items-center gap-2 border-b border-line-soft pr-2 pl-[18px]">
        <h2 title={file} className="flex min-w-0 font-mono text-small select-text">
          <span className="truncate whitespace-pre text-ink-3">
            {revealHidden(file.slice(0, -name.length)).replaceAll("/", " / ")}
          </span>
          <span className="max-w-full shrink-0 truncate">{revealHidden(name)}</span>
        </h2>
        <span className="flex shrink-0 items-center gap-1 text-small text-ink-3 @max-[480px]:sr-only">
          <Lock size={11} aria-hidden="true" />
          Read only
        </span>
        <span className="flex-1" />
        {prompt && mark && (
          <Pill
            title={`What P${prompt.number} changed in this file`}
            className="shrink-0"
            onClick={() => controller.showDiff(prompt.id, mark.lastStepId ?? OUTSIDE_NODE, file)}
          >
            <GitCompare size={14} aria-hidden="true" />
            <span className="@max-[600px]:sr-only">Diff</span>
          </Pill>
        )}
        {hasCode && (
          <IconButton
            label="Comment on the selected lines"
            shortcut="Enter"
            onClick={() => reader.current?.comment()}
          >
            <MessageSquarePlus size={16} aria-hidden="true" />
          </IconButton>
        )}
        <OpenInEditor
          key={file}
          file={file}
          version={String(version)}
          target={() => ({ file, line: reader.current?.line() ?? 1 })}
        />
        {hasReasons && (
          <IconButton
            label={why ? "Hide why this file changed" : "Show why this file changed"}
            aria-expanded={why}
            onClick={() => controller.changeCode({ why: !why })}
          >
            <PanelRight size={16} aria-hidden="true" />
          </IconButton>
        )}
      </header>
      <div className="relative min-h-0 flex-1">
        {reading && (
          <Content
            project={project}
            reading={reading}
            origin={origin}
            onReader={keepReader}
            onChoose={setLine}
          />
        )}
        {isLate && <Loading key={file} after={200} />}
      </div>
    </section>
  );
  return (
    <div className="@container min-w-0 flex-1">
      <div className="flex h-full @max-[680px]:flex-col">
        {code}
        {why && content && hasReasons && <Why content={content} line={line} origin={origin} />}
      </div>
    </div>
  );
}

function Content({
  project,
  reading: { file, content, problem },
  origin,
  onReader,
  onChoose,
}: {
  project: Project;
  reading: Reading;
  /** What the chosen line is from. */
  origin: Origin;
  onReader: (reader: Reader | null) => void;
  onChoose: (line: number | null) => void;
}) {
  const controller = useController();
  const { line, file: wanted } = useCode();
  const selected = useProject((state) => state.selectedId);
  const comments = useFileComments(file, selected);
  const marks = useMemo(
    () => (content ? lineMarks(content, origin, selected) : []),
    [content, origin, selected],
  );
  if (problem !== null || !content) return <Note>{problem}</Note>;
  const { text, skippedReason } = content;
  if (skippedReason) {
    return <Note>{SKIPPED[skippedReason] ?? "Trama cannot show this file."}</Note>;
  }
  if (text === null) return <Note>This file is not in the project anymore.</Note>;
  if (text === "") return <Note>The file is empty.</Note>;
  return (
    <Editor
      project={project}
      file={file}
      text={text}
      marks={marks}
      comments={comments}
      isWanted={file === wanted}
      goTo={file === wanted ? line : null}
      onReader={onReader}
      onChoose={onChoose}
      onComment={(lines) =>
        controller.comments.start({
          promptId: selected,
          file,
          changeId: null,
          isOld: false,
          ...lines,
        })
      }
    />
  );
}

/** The comments on the file as it is now, and the ones of a diff whose lines are still in it. */
function useFileComments(file: string, promptId: string | null): readonly Placed[] {
  const all = useAllComments();
  const places = useCommentsState((state) => state.places);
  return useMemo(
    () =>
      all.flatMap((comment) => {
        const { id, changeId, isOld } = comment;
        if (comment.file !== file || comment.promptId !== promptId || isOld) return [];
        const place = places[id];
        if (changeId !== null && !place) return [];
        return { comment, place: place === undefined ? comment : place };
      }),
    [all, places, file, promptId],
  );
}
