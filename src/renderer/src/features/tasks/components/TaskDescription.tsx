import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { ExternalMarkdownLink } from '@/features/chat';
import { splitMentions } from '../lib/mentions';
import { MentionChip } from './MentionChip';

export interface TaskDescriptionProps {
  markdown: string;
  agents: Agent[];
}

const MENTION = 'mention:';

const components: Components = {
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  strong: ({ children }) => <strong className="font-medium text-fg">{children}</strong>,
  code: ({ children }) => (
    <code className="rounded-xs bg-inset px-1 py-0.5 font-mono text-xs text-fg">{children}</code>
  ),
  a: ({ children, href }) =>
    href?.startsWith(MENTION) ? (
      <MentionChip agentId={href.slice(MENTION.length)}>{children}</MentionChip>
    ) : (
      <ExternalMarkdownLink href={href}>{children}</ExternalMarkdownLink>
    ),
  // An image of a remote issue can be a tracking pixel: its text says what it is.
  img: ({ alt }) => <>{alt}</>,
};

/** Turns `@Name` into a link the renderer draws as a mention (outside code spans). */
function linkMentions(markdown: string, agents: Agent[]): string {
  return markdown
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith('`')
        ? part
        : splitMentions(part, agents)
            .map((segment) =>
              segment.kind === 'mention'
                ? `[${segment.text}](${MENTION}${segment.id})`
                : segment.text,
            )
            .join(''),
    )
    .join('');
}

const urlTransform = (url: string) => (url.startsWith(MENTION) ? url : defaultUrlTransform(url));

/** The task description rendered as markdown, at reading size, with agent mentions. */
export function TaskDescription({ markdown, agents }: TaskDescriptionProps) {
  const { t } = useTranslation('tasks');
  if (!markdown.trim()) {
    return <p className="text-sm text-fg-muted">{t('drawer.noDescription')}</p>;
  }
  return (
    <div className="text-base leading-[22px] text-fg-secondary">
      <Markdown remarkPlugins={[remarkGfm]} components={components} urlTransform={urlTransform}>
        {linkMentions(markdown, agents)}
      </Markdown>
    </div>
  );
}
