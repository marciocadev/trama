import { MAX_ATTEMPTS, MAX_CHECK_MINUTES } from "@trama/core/protocol";
import { useId, useState } from "react";
import { useApp, useChecks, useController } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { useModal } from "../../ui/useModal.ts";

/** The command that checks the open project, and what happens when it fails. */
export function ChecksDialog() {
  const checksOpen = useApp((state) => state.checksOpen);
  const root = useApp(({ project }) => project?.root);
  return checksOpen && root !== undefined ? <Form key={root} /> : null;
}

const FIELD =
  "h-8 rounded-control border border-line bg-page-b px-2 select-text placeholder:text-ink-3 disabled:text-ink-3";

function Form() {
  const controller = useController();
  const project = useApp((state) => state.project);
  const saved = useChecks();
  const dialog = useModal();
  const help = useId();
  const [command, setCommand] = useState(saved.command);
  const [minutes, setMinutes] = useState(String(saved.minutes));
  const [sends, setSends] = useState(saved.sends);
  const [attempts, setAttempts] = useState(String(saved.attempts));
  return (
    <dialog
      ref={dialog}
      aria-labelledby="checks-title"
      onClose={() => controller.showChecks(false)}
      className="m-auto max-h-[calc(100%-48px)] w-[520px] max-w-[calc(100%-48px)] overflow-y-auto rounded-panel border border-line bg-raised p-5 text-ink shadow-float backdrop:bg-page-a/70"
    >
      {/* The browser checks the numbers before it submits. */}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void controller.setChecks({
            command: command.trim(),
            minutes: Number(minutes),
            sends,
            attempts: Number(attempts),
          });
          dialog.current?.close();
        }}
      >
        <h2 id="checks-title" className="text-title font-semibold break-words">
          Checks of {project?.name}
        </h2>
        <p className="mt-2 text-ink-2">
          Trama runs this command when a prompt that changed files ends, and shows whether it
          passed.
        </p>
        <input
          type="text"
          aria-label="Command that checks the project"
          aria-describedby={help}
          placeholder="pnpm test"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          className={`${FIELD} mt-4 w-full font-mono text-small`}
        />
        <p id={help} className="mt-1.5 text-small text-ink-3">
          It runs in the folder of the project, as if you typed it in a terminal, and nobody asks
          for your permission each time. It stays in the settings of this app: a file of the project
          cannot set it. Leave it empty to check nothing.
        </p>
        <label className="mt-4 flex items-center gap-2 text-ink-2">
          Stop it after
          <input
            type="number"
            required
            min={1}
            max={MAX_CHECK_MINUTES}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
            className={`${FIELD} w-[72px]`}
          />
          minutes
        </label>
        <label className="mt-4 flex items-start gap-2.5 text-ink-2">
          <input
            type="checkbox"
            checked={sends}
            onChange={(event) => setSends(event.target.checked)}
            className="mt-0.5 size-3.5 shrink-0 accent-action"
          />
          <span>
            Send failures to Claude by itself
            <span className="block text-small text-ink-3">
              Only the message is automatic, and it uses your Claude plan. You still approve each
              plan. Prompts of the terminal only show the result.
            </span>
          </span>
        </label>
        <label className="mt-2 flex items-center gap-2 pl-6 text-ink-2">
          At most
          <input
            type="number"
            required
            min={1}
            max={MAX_ATTEMPTS}
            disabled={!sends}
            value={attempts}
            onChange={(event) => setAttempts(event.target.value)}
            className={`${FIELD} w-[60px]`}
          />
          times after each prompt of yours
        </label>
        <div className="mt-5 flex justify-end gap-2">
          <Pill onClick={() => dialog.current?.close()}>Cancel</Pill>
          <Pill type="submit" filled>
            Save
          </Pill>
        </div>
      </form>
    </dialog>
  );
}
