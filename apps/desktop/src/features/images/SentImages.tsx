import type { PromptGraph } from "@trama/core/protocol";
import { ImageOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp, useProject } from "../../app/controller.ts";
import { problemOf } from "../../app/project.ts";
import { Thumbnail } from "./ImageBox.tsx";

/** The images that went with a prompt. */
export function SentImages({ prompt: { id, images } }: { prompt: PromptGraph }) {
  if (images === 0) return null;
  return (
    <ul aria-label="Images of the prompt" className="my-1.5 flex flex-wrap gap-2">
      {Array.from({ length: images }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: what was sent does not change
        <li key={index}>
          <SentImage promptId={id} index={index} />
        </li>
      ))}
    </ul>
  );
}

function SentImage({ promptId, index }: { promptId: string; index: number }) {
  const project = useApp((state) => state.project);
  const canRead = useProject(({ connection }) => connection === "ready");
  const [image, setImage] = useState<Blob | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!project || !canRead) return;
    let isHere = true;
    project.readImage(promptId, index).then(
      (read) => isHere && setImage(read),
      (error: unknown) => isHere && setProblem(problemOf(error).message),
    );
    return () => {
      isHere = false;
    };
  }, [project, canRead, promptId, index]);

  if (image) return <Thumbnail image={image} name={`Image ${index + 1}`} />;
  return (
    <span
      title={problem ?? undefined}
      className="grid size-14 place-items-center rounded-control border border-line-soft text-ink-3"
    >
      {problem && <ImageOff size={16} role="img" aria-label={problem} />}
    </span>
  );
}
