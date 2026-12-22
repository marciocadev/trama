/** Lines added and removed. */
export function Lines({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono tabular-nums">
      <span className="text-done">+{added}</span>{" "}
      <span className="text-alert">
        <span className="sr-only">and </span>−{removed}
      </span>
    </span>
  );
}
