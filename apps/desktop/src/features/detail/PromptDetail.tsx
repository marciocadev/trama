import type { PromptGraph } from "@trama/core/protocol";
import { useProject } from "../../app/controller.ts";
import { Status } from "../../ui/Status.tsx";
import { timeAgo } from "../../ui/time.ts";
import { PromptChecks } from "../checks/PromptChecks.tsx";
import { describeAuto, describeSetup } from "../prompt/models.ts";
import { PromptUsage } from "../usage/PromptUsage.tsx";
import { Answer } from "./Answer.tsx";
import { AskedFor } from "./AskedFor.tsx";
import { Panel, Section } from "./DetailPanel.tsx";

export function PromptDetail({ prompt }: { prompt: PromptGraph }) {
  const streamed = useProject(({ live }) => live[prompt.id]?.text ?? "");
  const { status, failure, permissions, plans, source, usage, chosen } = prompt;
  const answer = prompt.answer ?? streamed.trim();
  const plan = plans.at(-1);
  const setup = describeSetup(prompt);
  const auto = describeAuto(prompt);
  return (
    <Panel
      prompt={prompt}
      eyebrow={<Status status={status} failure={failure} asks={permissions.length > 0} />}
      title={`Prompt P${prompt.number}`}
    >
      {failure && <p className="break-words text-alert select-text">{failure.message}</p>}
      <PromptChecks prompt={prompt} />
      {answer && (
        <Section title={prompt.answer === null ? "Claude is saying" : "Answer"}>
          <Answer text={answer} />
        </Section>
      )}
      {plan?.summary && (
        <Section title="Plan">
          <p className="break-words text-ink-2 select-text">{plan.summary}</p>
          {chosen?.direct && plan.status === "approved" && (
            <p className="mt-1.5 text-small text-ink-3">Started without review, as you chose.</p>
          )}
        </Section>
      )}
      <AskedFor prompt={prompt} />
      {usage && <PromptUsage promptId={prompt.id} steps={prompt.steps} usage={usage} />}
      <p className="text-small text-ink-3">
        {prompt.attempt === null
          ? `Sent from ${source === "app" ? "Trama" : "the terminal"}, `
          : `Sent by Trama because the checks failed, attempt ${prompt.attempt}, `}
        {timeAgo(prompt.createdAt)}
        {setup && ` · ${setup}`}
      </p>
      {auto && <p className="text-small text-ink-3">{auto}</p>}
      {prompt.imported && (
        <p className="text-small text-ink-3">
          From the history of the repository, which has no answers, evidence or code.
        </p>
      )}
    </Panel>
  );
}
