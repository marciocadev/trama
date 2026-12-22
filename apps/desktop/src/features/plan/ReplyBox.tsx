import type { PromptGraph } from "@trama/core/protocol";
import { CornerDownLeft } from "lucide-react";
import { useController, useView } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { TextLine } from "./TextLine.tsx";

/** Goes on with the same conversation. */
export function ReplyBox({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const { reply } = useView(prompt.id);
  const send = () => void controller.reply(prompt);
  const empty = reply.trim() === "";
  return (
    <>
      <TextLine
        label="Continue this conversation"
        value={reply}
        onChange={(text) => controller.changeView(prompt.id, { reply: text })}
        onSend={send}
      />
      <Pill filled={!empty} disabled={empty} onClick={send} className="w-[84px] shrink-0">
        Go
        <CornerDownLeft size={14} aria-hidden="true" />
      </Pill>
    </>
  );
}
