import { Brain } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ConfirmDialog } from '@/design-system/primitives';
import { isId, legacyEntityId, useCommand, useQuery, type OutputOf } from '@/services';
import { cn } from '@/shared/lib/cn';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';

type Card = BlockOf<'memory'>;
type Detail = OutputOf<'memory.get'>;
type Label = NonNullable<Card['status']> | 'removed' | 'loading' | 'unavailable';
type Removed = Pick<Detail, 'scope' | 'agentId' | 'title' | 'kind' | 'content' | 'pinned'>;
interface MemoryBlockProps {
  block: Card;
  messageId?: string;
}

const style =
  'shrink-0 rounded-sm px-1.5 text-xs font-medium text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg';
function Status({ block, label, children }: { block: Card; label: Label; children?: ReactNode }) {
  const { t } = useBlocksT();
  const active = label === 'saved' || label === 'updated';
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-2 text-sm" aria-live="polite">
      <Brain
        strokeWidth={1.75}
        aria-hidden
        className={cn('size-3.5 shrink-0', active ? 'text-ai' : 'text-fg-faint')}
      />
      <p className="min-w-0 truncate">
        <span className={cn('font-medium', active ? 'text-ai' : 'text-fg-muted')}>
          {t('memory.' + label)}
        </span>
        <span className="text-fg-muted"> — </span>
        <span className={cn('text-fg-secondary', label === 'removed' && 'line-through')}>
          {block.text}
        </span>
      </p>
      {active && block.warning === 'memory.pin_limit' ? (
        <span className="text-xs text-fg-muted">{t('memory.pinLimit')}</span>
      ) : null}
      {label === 'pending' && isId('apr', block.approvalId) ? (
        <Link className={style} to="/inbox">
          {t('memory.review')}
        </Link>
      ) : null}
      {children}
    </div>
  );
}

export function MemoryBlock({ block, messageId }: MemoryBlockProps) {
  const id = block.memoryId;
  if (!isId('mem', id) || block.status === 'rejected')
    return <Status block={block} label={block.status ?? 'saved'} />;
  return <LiveMemory key={id} id={id} block={block} messageId={messageId} />;
}

function LiveMemory({ block, id, messageId }: MemoryBlockProps & { id: Detail['id'] }) {
  const { t } = useBlocksT();
  const [replacement, setReplacement] = useState<Detail['id']>();
  const [removed, setRemoved] = useState<Removed>();
  const current = replacement ?? id;
  const query = useQuery('memory.get', { id: current });
  const create = useCommand('memory.create');
  if (removed || query.error?.code === 'memory.not_found') {
    const recreate = async () => {
      if (!removed) return;
      const result = await create.run(removed);
      if (result) {
        setReplacement(result.id);
        setRemoved(undefined);
      }
    };
    return (
      <Status block={block} label="removed">
        {removed ? (
          <button
            className={style}
            type="button"
            onClick={() => void recreate()}
            disabled={create.state === 'pending'}
          >
            {t('memory.saveAgain')}
          </button>
        ) : null}
      </Status>
    );
  }
  if (query.status === 'loading') return <Status block={block} label="loading" />;
  const entry = query.data;
  if (query.status !== 'ready' || !entry || entry.id !== current)
    return (
      <Status block={block} label="unavailable">
        <button className={style} type="button" onClick={() => void query.refetch()}>
          {t('common:actions.retry')}
        </button>
      </Status>
    );
  if (entry.status !== 'active') return <Status block={block} label={entry.status} />;
  const label = block.status === 'updated' && !replacement ? 'updated' : 'saved';
  const owner = entry.agentId ?? entry.provenance.agentId;
  const accessible =
    entry.title === block.text &&
    !entry.tainted &&
    (!messageId || !entry.provenance.messageId || messageId === entry.provenance.messageId);
  return (
    <Status block={block} label={label}>
      {owner ? (
        <Link
          className={style}
          to={'/agents/' + legacyEntityId(owner) + '?section=memory&entry=' + entry.id}
        >
          {t('memory.open')}
        </Link>
      ) : null}
      {accessible ? (
        <MemoryUndo
          refresh={query.refetch}
          entry={entry}
          update={label === 'updated'}
          onRemove={setRemoved}
        />
      ) : null}
    </Status>
  );
}

function MemoryUndo({
  refresh,
  entry,
  update,
  onRemove,
}: {
  refresh: () => Promise<void>;
  entry: Detail;
  update: boolean;
  onRemove: (value: Removed) => void;
}) {
  const { t } = useBlocksT();
  const [review, setReview] = useState<Detail>();
  const [redoRevision, setRedoRevision] = useState<number>();
  const forget = useCommand('memory.delete');
  const restore = useCommand('memory.restoreRevision');
  const previous = entry.revisions[0];
  if (update !== !!previous) return null;
  const redo = redoRevision !== undefined && previous?.rev === redoRevision;
  const confirm = async () => {
    // A feed update invalidates the exact version the person reviewed.
    if (entry !== review) return;
    if (previous) {
      if (await restore.run({ id: entry.id, rev: previous.rev })) {
        await refresh();
        setRedoRevision(redo ? undefined : previous.rev + 1);
      }
    } else if (await forget.run({ ids: [entry.id] })) {
      const { kind, scope, agentId, title, content, pinned } = entry;
      onRemove({ kind, scope, agentId, title, content, pinned });
    }
  };
  return (
    <>
      <button type="button" className={style} onClick={() => setReview(entry)}>
        {redo ? t('memory.redo') : t('common:actions.undo')}
      </button>
      <ConfirmDialog
        open={review === entry}
        onOpenChange={(open) => {
          if (!open) setReview(undefined);
        }}
        title={t(
          previous ? (redo ? 'memory.redoTitle' : 'memory.restoreTitle') : 'memory.forgetTitle',
          { title: entry.title },
        )}
        description={
          <>
            <span className="block break-words whitespace-pre-wrap">{entry.content}</span>
            {previous ? (
              <span className="mt-2 block break-words whitespace-pre-wrap">
                {t('memory.previous', { title: previous.title, content: previous.content })}
              </span>
            ) : null}
          </>
        }
        confirmLabel={t(previous ? 'memory.restore' : 'memory.forget')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={confirm}
      />
    </>
  );
}
