import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Renders provider text (changelogs) as GitHub-flavored markdown. Raw HTML is not rendered.
const components: Components = {
  h1: ({ children }) => <h3 className="mb-2 mt-4 text-base font-semibold text-[var(--color-foreground)] first:mt-0">{children}</h3>,
  h2: ({ children }) => <h3 className="mb-2 mt-4 text-base font-semibold text-[var(--color-foreground)] first:mt-0">{children}</h3>,
  h3: ({ children }) => <h4 className="mb-1.5 mt-3 text-sm font-semibold text-[var(--color-foreground)] first:mt-0">{children}</h4>,
  h4: ({ children }) => <h4 className="mb-1.5 mt-3 text-sm font-semibold text-[var(--color-foreground)] first:mt-0">{children}</h4>,
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-2 list-disc space-y-1 pl-5 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 list-decimal space-y-1 pl-5 last:mb-0">{children}</ol>,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" className="text-[var(--color-primary)] underline underline-offset-2">{children}</a>,
  code: ({ children }) => <code className="rounded bg-[var(--color-muted)] px-1 py-0.5 font-mono text-xs text-[var(--color-foreground)]">{children}</code>,
  pre: ({ children }) => <pre className="mb-2 overflow-x-auto rounded bg-[var(--color-muted)] p-2 last:mb-0 [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
  blockquote: ({ children }) => <blockquote className="mb-2 border-l-2 border-[var(--color-border)] pl-3 last:mb-0">{children}</blockquote>,
  table: ({ children }) => <div className="mb-2 overflow-x-auto last:mb-0"><table className="w-full border-collapse text-left">{children}</table></div>,
  th: ({ children }) => <th className="border-b border-[var(--color-border)] px-2 py-1 font-semibold text-[var(--color-foreground)]">{children}</th>,
  td: ({ children }) => <td className="border-b border-[var(--color-border)] px-2 py-1">{children}</td>,
  hr: () => <hr className="my-3 border-[var(--color-border)]" />,
  img: ({ alt }) => <span>{alt}</span>,
};

export function Markdown({ children }: { children: string }) {
  return <div className="break-words"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{children}</ReactMarkdown></div>;
}
