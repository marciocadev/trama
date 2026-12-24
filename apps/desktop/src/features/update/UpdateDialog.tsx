import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useApp, useController } from "../../app/controller.ts";
import type { Unfinished, UpdateState } from "../../app/updates.ts";
import { useStore } from "../../lib/store.ts";
import { IconButton, Pill } from "../../ui/Button.tsx";
import { useModal } from "../../ui/useModal.ts";
import { Answer } from "../detail/Answer.tsx";

/** The version that is installed, the one that is new, and the way from one to the other. */
export function UpdateDialog() {
  const { updates } = useController();
  const open = useStore(updates.store, (state) => state.open);
  return open ? <Update /> : null;
}

function Update() {
  const { updates, setFindUpdates } = useController();
  const isAutomatic = useApp(({ settings }) => settings.findUpdates);
  const state = useStore(updates.store);
  const dialog = useModal();
  const { found, installed, stage, problem } = state;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="update-title"
      onCancel={(event) => {
        event.preventDefault();
        updates.hide();
      }}
      className="m-auto max-h-[calc(100%-48px)] w-[520px] max-w-[calc(100%-48px)] flex-col overflow-hidden rounded-panel border border-line bg-raised text-ink shadow-float backdrop:bg-page-a/70 open:flex"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-line-soft py-2 pr-2 pl-5">
        <h2 id="update-title" className="min-w-0 truncate text-title font-semibold">
          {found ? `Trama ${found.version} is available` : "Updates"}
        </h2>
        <IconButton
          label="Close the updates"
          disabled={stage === "installing"}
          onClick={updates.hide}
        >
          <X size={16} />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
        <p className="text-ink-2">
          {installed && `You have version ${installed}. `}
          {!found && whatIsKnown(state)}
        </p>
        {found?.notes && (
          <section aria-label="What changed">
            <h3 className="mb-1.5 font-semibold">What changed</h3>
            <Answer text={found.notes} />
          </section>
        )}
        {problem && (
          <p role="alert" className="text-alert select-text">
            {problem}
          </p>
        )}
        {found && <NextStep state={state} />}
      </div>
      <label className="flex shrink-0 items-start gap-2.5 border-t border-line-soft px-5 py-3 text-ink-2">
        <input
          type="checkbox"
          checked={isAutomatic}
          onChange={(event) => setFindUpdates(event.target.checked)}
          className="mt-0.5 size-3.5 shrink-0 accent-action"
        />
        <span>
          Look for a new version once a day
          <span className="block text-small text-ink-3">
            Trama asks GitHub, which sees your address on the internet and nothing about your work.
          </span>
        </span>
      </label>
    </dialog>
  );
}

function whatIsKnown({ stage, isKnown }: UpdateState): string {
  if (stage === "looking") return "Looking for a new one…";
  return isKnown ? "It is the latest one." : "";
}

function NextStep({ state }: { state: UpdateState }) {
  const { updates } = useController();
  const { found, stage, progress, stopping, problem } = state;
  const page = <Pill onClick={() => void updates.openPage()}>Open the download page</Pill>;
  if (!found?.canInstall) {
    return (
      <Step text="This Trama came in a package of the system, such as a .deb or a .rpm. Download the new one and install it in the same way.">
        {page}
      </Step>
    );
  }
  switch (stage) {
    case "downloading":
      return (
        <div>
          <progress
            aria-label="Download"
            max={100}
            value={progress}
            className="block h-1.5 w-full appearance-none overflow-hidden rounded-pill bg-raised-2 [&::-webkit-progress-bar]:bg-raised-2 [&::-webkit-progress-value]:bg-action"
          />
          <p className="mt-2 text-small text-ink-3">
            {progress}%. Then Trama closes and opens again. You can close this and go on working,
            and it waits for you.
          </p>
        </div>
      );
    case "installing":
      return (
        <p role="status" className="animate-breathe text-ink-2">
          Installing. Trama closes and opens again…
        </p>
      );
    case "ready":
      if (stopping.length > 0) {
        return (
          <Step text={whatStops(stopping)}>
            <Pill onClick={updates.hide}>Later</Pill>
            <Pill filled onClick={() => void updates.install(true)}>
              Stop and update
            </Pill>
          </Step>
        );
      }
      return (
        <Step text={WHAT_IS_LOST}>
          {problem && page}
          <Pill filled onClick={() => void updates.install()}>
            Restart and update
          </Pill>
        </Step>
      );
    default:
      return (
        <Step text={WHAT_IS_LOST}>
          {problem && page}
          <Pill filled disabled={stage !== "idle"} onClick={() => void updates.download()}>
            Update
          </Pill>
        </Step>
      );
  }
}

const WHAT_IS_LOST =
  "Trama closes and opens again with the same projects. Send your replies and notes first: only the text of the Prompt tab is kept.";

function Step({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-ink-2">{text}</p>
      <div className="mt-3 flex justify-end gap-2">{children}</div>
    </div>
  );
}

const list = new Intl.ListFormat("en");

function whatStops(unfinished: readonly Unfinished[]): string {
  const names = unfinished.map(
    ({ name, prompts }) => `${list.format(prompts.map((number) => `P${number}`))} of ${name}`,
  );
  const isOne = unfinished.flatMap(({ prompts }) => prompts).length === 1;
  return isOne
    ? `${names[0]} is not finished, and the update stops it. What it already changed stays in your files.`
    : `${list.format(names)} are not finished, and the update stops them. What they already changed stays in your files.`;
}
