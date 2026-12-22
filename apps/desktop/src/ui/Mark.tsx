/** Two warp threads and a weft that goes over one and under the other. */
export function Mark({ rooted = false, className }: { rooted?: boolean; className?: string }) {
  // With `rooted` the warp runs to the bottom edge, for the mark that rises from the prompt box.
  const first = rooted ? "M28 43h12v47h-12z" : "M28 43h12v33a6 6 0 0 1-12 0z";
  const second = rooted
    ? "M56 14a6 6 0 0 1 12 0v76h-12z"
    : "M56 14a6 6 0 0 1 12 0v62a6 6 0 0 1-12 0z";
  return (
    <svg viewBox="0 0 96 90" aria-hidden="true" className={className}>
      <path className="fill-thread-1" d={`M28 21v-7a6 6 0 0 1 12 0v7z${first}`} />
      <path className="fill-thread-2" d={second} />
      <path className="fill-thread-3" d="M51 26v12H14a6 6 0 0 1 0-12zM73 26h9a6 6 0 0 1 0 12h-9z" />
    </svg>
  );
}
