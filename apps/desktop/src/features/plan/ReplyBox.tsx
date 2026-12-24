import type { PromptGraph } from "@trama/core/protocol";
import { CornerDownLeft } from "lucide-react";
import { useComments, useController, useView } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { AddImage, ImageBox, WaitingImages } from "../images/ImageBox.tsx";
import { TextLine } from "./TextLine.tsx";

/** Goes on with the same conversation. */
export function ReplyBox({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const { reply } = useView(prompt.id);
  const send = () => void controller.reply(prompt);
  const hasComments = useComments(prompt.id).length > 0;
  const empty = reply.trim() === "" && !hasComments;
  const box = { reply: prompt.id };
  return (
    <ImageBox box={box} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-panel">
      <WaitingImages box={box} className="w-full" />
      <TextLine
        label={hasComments ? "Anything else to say?" : "Continue this conversation"}
        value={reply}
        onChange={(text) => controller.changeView(prompt.id, { reply: text })}
        onSend={send}
      />
      <AddImage box={box} />
      <Pill filled={!empty} disabled={empty} onClick={send} className="w-[84px] shrink-0">
        Go
        <CornerDownLeft size={14} aria-hidden="true" />
      </Pill>
    </ImageBox>
  );
}
