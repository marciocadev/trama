/** Aliases that `claude --model` accepts. Without one, Claude Code uses the user's own default. */
export const MODELS: readonly { value: string | null; label: string }[] = [
  { value: null, label: "Default model" },
  { value: "fable", label: "Fable" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
];
