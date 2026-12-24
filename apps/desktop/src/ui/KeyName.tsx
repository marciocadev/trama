/** Keys as they are on the keyboard, such as "Enter". */
export function KeyName({ children }: { children: string }) {
  return (
    <kbd className="rounded-[5px] border border-line px-1.5 font-sans text-label leading-[17px] whitespace-nowrap text-ink-2">
      {children}
    </kbd>
  );
}
