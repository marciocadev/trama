import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * The text of Claude as Markdown. It is untrusted: HTML stays as text, pictures are not loaded and
 * links do not lead anywhere, they only show their address.
 */
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <span title={href} className="break-words underline decoration-line underline-offset-2">
      {children}
      {href && /^https?:/.test(href) && !isSameText(children, href) && (
        <span className="text-ink-3"> ({href})</span>
      )}
    </span>
  ),
  img: ({ alt, src }) => <span className="text-ink-3">[{alt || String(src ?? "picture")}]</span>,
  h1: ({ children }) => <h4 className="font-semibold text-ink">{children}</h4>,
  h2: ({ children }) => <h4 className="font-semibold text-ink">{children}</h4>,
  h3: ({ children }) => <h4 className="font-semibold text-ink">{children}</h4>,
  h4: ({ children }) => <h4 className="font-semibold text-ink">{children}</h4>,
  h5: ({ children }) => <h4 className="font-semibold text-ink">{children}</h4>,
  h6: ({ children }) => <h4 className="font-semibold text-ink">{children}</h4>,
  ul: ({ children }) => <ul className="grid list-disc gap-1 pl-4">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="grid list-decimal gap-1 pl-5">
      {children}
    </ol>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-control border border-line-soft bg-raised p-2.5 font-mono text-small [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  code: ({ children }) => (
    <code className="rounded-[4px] bg-raised-2 px-1 py-px font-mono text-small break-words text-ink">
      {children}
    </code>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-line pl-3 text-ink-3">{children}</blockquote>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="text-small [&_td]:border-t [&_td]:border-line-soft [&_td]:py-1 [&_td]:pr-3 [&_td]:align-top [&_th]:py-1 [&_th]:pr-3 [&_th]:text-left">
        {children}
      </table>
    </div>
  ),
  hr: () => <hr className="border-line-soft" />,
};

export const Answer = memo(({ text }: { text: string }) => (
  <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 leading-relaxed break-words text-ink-2 select-text">
    <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
      {text}
    </Markdown>
  </div>
));

function isSameText(children: unknown, href: string): boolean {
  return (
    typeof children === "string" && href.replace(/\/$/, "").endsWith(children.replace(/\/$/, ""))
  );
}
