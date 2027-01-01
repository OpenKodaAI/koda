import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import { cn } from '@/shared/lib/cn';
import { CodeBlock } from '../code/CodeBlock';
import { RemoteImage } from '../media/RemoteImage';
import { remoteOf } from '../media/remote-images';
import { MarkdownLink } from './MarkdownLink';
import { TaskCheck } from './TaskCheck';
import { textOf } from './text-of';

/** Fenced code becomes a full code block; the language comes from `language-x`. */
function Pre({ children }: { children?: ReactNode }) {
  const child = isValidElement(children)
    ? (children as ReactElement<{ className?: string; children?: ReactNode }>)
    : null;
  const language = /language-([\w-]+)/.exec(child?.props.className ?? '')?.[1] ?? 'text';
  const code = textOf(child?.props.children).replace(/\n$/, '');
  return (
    <div className="my-3">
      <CodeBlock block={{ type: 'code', language, code }} />
    </div>
  );
}

/**
 * A markdown image (L03 §5.10): only `data:`, `blob:` and `koda-blob:` sources load by themselves.
 * A remote image is the click-to-load placeholder; any other source (a `file:` path, a script
 * scheme) loads nothing and shows its alt text.
 */
function MarkdownImage({ src, alt }: { src?: string | undefined; alt?: string | undefined }) {
  if (src && /^(data:image\/|blob:|koda-blob:)/i.test(src)) {
    return <img src={src} alt={alt ?? ''} className="my-2 max-w-full rounded-lg" />;
  }
  const remote = remoteOf(src);
  if (remote) {
    return (
      <RemoteImage
        remote={remote}
        alt={alt}
        className="my-2 block min-h-24 w-full max-w-md overflow-hidden rounded-lg"
      />
    );
  }
  return alt ? <span className="text-fg-muted">{alt}</span> : null;
}

export const markdownComponents: Components = {
  img: ({ src, alt }) => (
    <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} />
  ),
  h1: ({ children }) => (
    <h1 className="mt-5 mb-2 text-xl font-semibold tracking-tight">{children}</h1>
  ),
  h2: ({ children }) => <h2 className="mt-5 mb-2 text-lg font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-4 mb-1.5 text-base font-semibold">{children}</h3>,
  h4: ({ children }) => (
    <h4 className="mt-3 mb-1 text-sm font-semibold text-fg-secondary">{children}</h4>
  ),
  p: ({ children }) => <p className="my-2 leading-[inherit]">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-fg">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-fg-muted">{children}</del>,
  a: ({ href, children }) => (
    <MarkdownLink href={href} label={textOf(children)}>
      {children}
    </MarkdownLink>
  ),
  ul: ({ children, className }) => (
    <ul
      className={cn(
        'my-2 flex flex-col gap-1 pl-5',
        className?.includes('contains-task-list')
          ? 'list-none pl-0.5'
          : 'list-disc marker:text-fg-faint',
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 flex list-decimal flex-col gap-1 pl-5 marker:text-fg-muted marker:tabular">
      {children}
    </ol>
  ),
  li: ({ children, className }) => (
    <li
      className={cn(
        'pl-1',
        className?.includes('task-list-item') && 'relative list-none pl-6 [&>p]:my-0',
      )}
    >
      {children}
    </li>
  ),
  input: ({ checked }) => <TaskCheck checked={Boolean(checked)} />,
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-line-strong pl-3 text-fg-secondary [&>p]:my-1">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-line" />,
  code: ({ children }) => (
    <code className="rounded-xs border border-line bg-inset px-1 py-px font-mono [font-feature-settings:normal] text-[0.86em] text-fg [font-variant-ligatures:none]">
      {children}
    </code>
  ),
  pre: Pre,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-inset text-left">{children}</thead>,
  th: ({ children }) => (
    <th className="border-b border-line px-3 py-1.5 text-xs font-medium text-fg-muted">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-line px-3 py-1.5 align-top tabular [tr:last-child_&]:border-b-0">
      {children}
    </td>
  ),
};
