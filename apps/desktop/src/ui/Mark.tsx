/** Six threads that go over and under each other. The same drawing as `src-tauri/icons/icon.svg`. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" aria-hidden="true" className={className}>
      <g transform="translate(512 512) rotate(45) scale(1.2)">
        <path
          className="fill-thread-1"
          d="M-287 -143A47 47 0 0 1 -287 -237H-65V-143ZM65 -143V-237H287A47 47 0 0 1 287 -143Z"
        />
        <path
          className="fill-thread-2"
          d="M-287 47A47 47 0 0 1 -287 -47H-255V47ZM-125 47V-47H125V47ZM255 47V-47H287A47 47 0 0 1 287 47Z"
        />
        <path
          className="fill-thread-3"
          d="M-287 237A47 47 0 0 1 -287 143H-65V237ZM65 237V143H287A47 47 0 0 1 287 237Z"
        />
        <path
          className="fill-thread-4"
          d="M-237 -287A47 47 0 0 1 -143 -287V-255H-237ZM-237 -125H-143V125H-237ZM-237 255H-143V287A47 47 0 0 1 -237 287Z"
        />
        <path
          className="fill-thread-5"
          d="M-47 -287A47 47 0 0 1 47 -287V-65H-47ZM-47 65H47V287A47 47 0 0 1 -47 287Z"
        />
        <path
          className="fill-thread-6"
          d="M143 -287A47 47 0 0 1 237 -287V-255H143ZM143 -125H237V125H143ZM143 255H237V287A47 47 0 0 1 143 287Z"
        />
      </g>
    </svg>
  );
}
