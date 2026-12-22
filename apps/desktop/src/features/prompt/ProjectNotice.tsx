import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useApp, useController, useProject } from "../../app/controller.ts";
import type { Problem } from "../../app/project.ts";
import type { Platform } from "../../lib/backend.ts";
import { Pill } from "../../ui/Button.tsx";
import { Command } from "../../ui/Command.tsx";

/** From https://code.claude.com/docs/en/setup. */
const INSTALL: Record<Platform, string> = {
  windows: "irm https://claude.ai/install.ps1 | iex",
  macos: "curl -fsSL https://claude.ai/install.sh | bash",
  linux: "curl -fsSL https://claude.ai/install.sh | bash",
};
const SIGN_IN = "claude auth login";

/** What stops the user from sending a prompt, or what they must know before the first one. */
export function ProjectNotice() {
  const { backend } = useController();
  const { project } = useApp();
  const { connection, problem, view } = useProject();
  if (!project) return null;
  if (connection === "loading") {
    return (
      <p role="status" className="mt-5 animate-breathe text-ink-3">
        Opening {project.name}…
      </p>
    );
  }
  if (connection === "offline") return <OfflineNotice problem={problem} />;
  if (view?.claude.status === "missing") {
    return (
      <Notice title="Claude Code is not installed" action="Check again">
        <p>Trama runs the Claude Code on this computer. Install it from a terminal:</p>
        <Command text={INSTALL[backend.platform]} />
      </Notice>
    );
  }
  if (view?.claude.status === "logged_out") {
    return (
      <Notice title="Claude Code is not signed in" action="Check again">
        <p>Sign in from a terminal. Trama never sees your account.</p>
        <Command text={SIGN_IN} />
      </Notice>
    );
  }
  return view?.enabled === false ? <FirstPrompt name={project.name} /> : null;
}

export function OfflineNotice({ problem }: { problem: Problem | null }) {
  switch (problem?.code) {
    case "already_open":
      return (
        <Notice title="This project is open in another window" action="Try again">
          <p>Close it there first. Two windows cannot follow the same prompts.</p>
        </Notice>
      );
    case "node_missing":
    case "node_outdated":
      return (
        <Notice title="Node is missing or too old" action="Try again">
          <p>{problem.message} Install a current version from nodejs.org.</p>
        </Notice>
      );
    case "not_a_folder":
      return (
        <Notice title="The folder was not found" action="Try again">
          <p>It may have been moved or deleted.</p>
        </Notice>
      );
    default:
      return (
        <Notice title="Trama lost its connection to the project" action="Reconnect">
          <p>
            Reconnect to continue. A run that was in progress ends then, and the changes it made
            stay.
          </p>
          {problem?.message && (
            <p className="font-mono text-small break-all text-ink-3 select-text">
              {problem.message}
            </p>
          )}
        </Notice>
      );
  }
}

function Notice({
  title,
  action,
  children,
}: {
  title: string;
  action: string;
  children: ReactNode;
}) {
  const controller = useController();
  return (
    <section role="status" className="mt-5 flex w-[600px] max-w-full items-start gap-3">
      <CircleAlert size={16} aria-hidden="true" className="mt-px shrink-0 text-alert" />
      <div className="grid min-w-0 flex-1 gap-2 text-ink-2">
        <h2 className="font-semibold text-ink">{title}</h2>
        {children}
      </div>
      <Pill onClick={() => void controller.refresh()}>{action}</Pill>
    </section>
  );
}

function FirstPrompt({ name }: { name: string }) {
  const controller = useController();
  const { keepHistory } = useApp();
  return (
    <section className="mt-5 grid w-[600px] max-w-full gap-2.5 text-ink-2">
      <p>
        Your first prompt creates a <code className="font-mono text-small">.trama</code> folder in{" "}
        {name}.
      </p>
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={keepHistory}
          onChange={(event) => controller.setKeepHistory(event.target.checked)}
          className="mt-0.5 size-3.5 shrink-0 accent-action"
        />
        <span>
          Keep the history in the repository
          <span className="block text-small text-ink-3">
            The text of your prompts and their steps go to{" "}
            <code className="font-mono">.trama/history</code>, to be committed with the project.
            Code and answers do not.
          </span>
        </span>
      </label>
    </section>
  );
}
