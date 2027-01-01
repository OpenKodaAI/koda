import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ExternalMarkdownLink } from '@/features/chat';
import { cn } from '@/shared/lib/cn';

const components: Components = {
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-0.5 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-0.5 pl-5">{children}</ol>,
  strong: ({ children }) => <strong className="font-medium text-fg">{children}</strong>,
  // Never load tracking images embedded in a remote issue or review.
  img: ({ alt }) => <>{alt}</>,
  a: ({ children, href }) => <ExternalMarkdownLink href={href}>{children}</ExternalMarkdownLink>,
  code: ({ children }) => (
    <code className="rounded-xs bg-inset px-1 py-px font-mono text-[0.92em] text-fg">
      {children}
    </code>
  ),
};

export interface MarkdownProps {
  children: string;
  className?: string;
}

/** Compact markdown for PR descriptions, comments and issue bodies. */
export function Markdown({ children, className }: MarkdownProps) {
  return (
    <div className={cn('text-sm leading-relaxed text-fg-secondary', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
