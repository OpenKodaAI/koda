import { FileDiff } from 'lucide-react';
import { Link as RouterLink } from 'react-router';
import { Link } from '@/design-system/primitives';
import { useScrollFocusable } from '@/shared/hooks/use-scroll-focusable';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import type { BlockContext, BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { DiffHunkView } from './DiffHunkView';
import { useChangesHref } from './use-changes-href';

/** File status is quiet text; only additions and deletions get their colour. */
const statusTone = {
  modified: 'font-sans text-fg-muted',
  added: 'font-sans text-success',
  deleted: 'font-sans text-danger',
  renamed: 'font-sans text-fg-muted',
} as const;

export interface DiffBlockProps {
  block: BlockOf<'diff'>;
  context?: BlockContext;
}

/** A file's unified diff: header with path, status and counts, then hunks. */
export function DiffBlock({ block, context }: DiffBlockProps) {
  const { t } = useBlocksT();
  const [scrollRef, scrollTabIndex] = useScrollFocusable<HTMLDivElement>();
  const { file } = block;
  const changesHref = useChangesHref(context?.conversationId);

  return (
    <BlockCard>
      <BlockCardHeader
        variant="bar"
        icon={<FileDiff strokeWidth={1.75} />}
        title={
          <span className="font-mono font-normal text-fg-secondary" title={file.path}>
            {file.previousPath ? `${file.previousPath} → ` : null}
            {file.path}
          </span>
        }
        meta={
          <span className="flex items-center gap-2 font-mono">
            <span className={statusTone[file.status]}>{t(`diff.status.${file.status}`)}</span>
            <span className="text-success">+{file.added}</span>
            <span className="-ml-1 text-danger">−{file.removed}</span>
          </span>
        }
        actions={
          changesHref ? (
            <Link variant="muted" asChild className="px-1.5 text-xs">
              <RouterLink to={changesHref}>{t('diff.openInChanges')}</RouterLink>
            </Link>
          ) : null
        }
      />
      <div
        ref={scrollRef}
        tabIndex={scrollTabIndex}
        className="overflow-x-auto py-1 font-mono [font-feature-settings:normal] text-xs leading-5 [font-variant-ligatures:none] focus-visible:-outline-offset-2"
        role="region"
        aria-label={t('diff.label', { path: file.path })}
      >
        <div className="grid w-max min-w-full">
          {file.hunks.map((hunk, index) => (
            <DiffHunkView key={index} hunk={hunk} />
          ))}
        </div>
      </div>
    </BlockCard>
  );
}
