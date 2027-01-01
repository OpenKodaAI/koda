import { Plus } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MemoryEntry } from '@/domain';
import { runCommand, useQuery } from '@/services';
import { usePage } from '../common/use-page';
import { Retry } from '../common/Retry';
import {
  Skeleton,
  ConfirmDialog,
  Button,
  EmptyState,
  IconButton,
  SearchInput,
  Select,
  Switch,
  Tabs,
} from '@/design-system/primitives';
import { memoryKinds, type MemoryFilter } from '../lib/memory';
import { useDraft } from '../store/draft-context';
import { MemoryDialog } from './MemoryDialog';
import { MemoryMenu } from './MemoryMenu';
import { PendingMemoryRow } from './PendingMemoryRow';
import { MemoryRow } from './MemoryRow';
import { SectionFrame } from './SectionFrame';

/** From this many entries on there is a search and a filter. */
const FILTER_FROM = 6;

type Scope = 'agent' | 'workspace' | 'pending';
function useSelectedEntry(agentId: string, local: MemoryEntry | 'new' | null) {
  const [params, setParams] = useSearchParams();
  const target = params.get('entry');
  const detail = useQuery('memory.get', { id: target ?? '' }, { enabled: !!target });
  const selected = detail.data;
  const editing =
    local ??
    (selected?.status === 'active' &&
    (selected.agentId === agentId || selected.scope === 'workspace')
      ? selected
      : null);
  return { editing, params, setParams, target, detail };
}
function useMemoryPage(agentId: string, scope: Scope, filter: MemoryFilter) {
  return usePage('memory.list', {
    scope: scope === 'workspace' ? 'workspace' : 'agent',
    ...(scope === 'workspace' ? {} : { agentId }),
    status: scope === 'pending' ? 'pending' : 'active',
    ...(filter.kind === 'all' ? {} : { kind: filter.kind }),
    query: filter.query.trim().slice(0, 512),
    limit: 50,
  });
}
export function MemorySection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const set = useDraft((state) => state.set);
  const saved = useDraft((state) => state.original.name);
  const [filter, setFilter] = useState<MemoryFilter>({ query: '', kind: 'all' });
  const [local, setEditing] = useState<MemoryEntry | 'new' | null>(null);
  const agentId = draft.coreId;
  const [scope, changeScope] = useState<Scope>('agent');
  const [deleting, remove] = useState<MemoryEntry>();
  const { editing, params, setParams, target, detail } = useSelectedEntry(agentId, local);
  const count = useQuery('memory.counts', { agentId });
  const counts = count.data;
  const page = useMemoryPage(agentId, scope, filter);
  const entries = page.items;
  /** Nothing is stored in this scope, so there is nothing to search or to merge either. */
  const empty =
    page.status !== 'loading' &&
    !page.failed &&
    !entries.length &&
    !filter.query &&
    filter.kind === 'all';
  /** A handful is read faster than searched. */
  const filterable =
    !empty && (entries.length >= FILTER_FROM || !!filter.query || filter.kind !== 'all');
  return (
    <SectionFrame
      section="memory"
      actions={
        <>
          {draft.memoryEnabled && !empty ? (
            <IconButton label={t('memory.add')} onClick={() => setEditing('new')}>
              <Plus strokeWidth={1.75} />
            </IconButton>
          ) : null}
          <MemoryMenu agentId={agentId} name={draft.name} confirmName={saved} counts={counts} />
          <Switch
            className="ml-1.5"
            checked={draft.memoryEnabled}
            onCheckedChange={(value) => set('memoryEnabled', value)}
            aria-label={t('memory.enabled')}
          />
        </>
      }
    >
      {!draft.memoryEnabled ? (
        <p className="text-sm text-fg-muted">{t('memory.disabledHint', { name: draft.name })}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Tabs
              label={t('recall.scope')}
              size="sm"
              value={scope}
              onValueChange={(v) => changeScope(v as typeof scope)}
              items={[
                { value: 'agent', label: draft.name, count: counts?.all },
                { value: 'workspace', label: t('recall.workspace') },
                // Something to accept or not: it is there while it waits.
                ...(counts?.pending || scope === 'pending'
                  ? [{ value: 'pending', label: t('recall.pending'), count: counts?.pending }]
                  : []),
              ]}
            />
            {filterable ? (
              <div className="ml-auto flex items-center gap-2">
                <Select<MemoryFilter['kind']>
                  variant="plain"
                  size="sm"
                  aria-label={t('memory.kindFilter')}
                  value={filter.kind}
                  onValueChange={(kind) => setFilter((current) => ({ ...current, kind }))}
                  options={(['all', ...memoryKinds] as const).map((kind) => ({
                    value: kind,
                    label: t(`memory.kinds.${kind}`),
                  }))}
                />
                <SearchInput
                  size="sm"
                  containerClassName="w-44"
                  value={filter.query}
                  onValueChange={(query) => setFilter((current) => ({ ...current, query }))}
                  placeholder={t('memory.search')}
                  aria-label={t('memory.search')}
                />
              </div>
            ) : null}
          </div>
          {page.failed ? (
            <Retry retry={page.refetch} />
          ) : page.status === 'loading' ? (
            <Skeleton lines={3} />
          ) : empty && scope === 'pending' ? (
            <EmptyState size="sm" title={t('recall.nonePending')} />
          ) : empty ? (
            <EmptyState
              size="sm"
              title={t('memory.emptyTitle')}
              description={t('memory.emptyHint', { name: draft.name })}
              action={
                <Button size="sm" variant="secondary" onClick={() => setEditing('new')}>
                  {t('memory.add')}
                </Button>
              }
            />
          ) : entries.length === 0 ? (
            <EmptyState
              size="sm"
              title={t('memory.noMatch')}
              description={t('memory.noMatchHint')}
            />
          ) : (
            <ul className="flex flex-col">
              {entries.map((entry) =>
                scope === 'pending' ? (
                  <PendingMemoryRow key={entry.id} entry={entry} refresh={page.refetch} />
                ) : (
                  <MemoryRow
                    key={entry.id}
                    entry={entry}
                    onTogglePin={() =>
                      void runCommand('memory.update', {
                        id: entry.id,
                        patch: { pinned: !entry.pinned },
                      }).catch(() => undefined)
                    }
                    onEdit={() => setEditing(entry)}
                    onDelete={() => remove(entry)}
                  />
                ),
              )}
            </ul>
          )}
          {page.hasMore && (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              disabled={page.refetching}
              onClick={() => void page.fetchNext()}
            >
              {t('recall.more')}
            </Button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) remove(undefined);
        }}
        title={t('common:actions.delete')}
        description={deleting?.title}
        confirmLabel={t('common:actions.delete')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={() => {
          if (deleting)
            void runCommand('memory.delete', { ids: [deleting.id] }).catch(() => undefined);
        }}
      />
      {target && detail.error && <Retry retry={detail.refetch} />}
      <MemoryDialog
        entry={editing === 'new' ? null : editing}
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
            if (target) {
              const next = new URLSearchParams(params);
              next.delete('entry');
              setParams(next, { replace: true });
            }
          }
        }}
        onSave={({ scope: target, ...entry }, patch) =>
          editing && editing !== 'new'
            ? runCommand('memory.update', { id: editing.id, patch })
            : runCommand('memory.create', {
                scope: target,
                ...(target === 'agent' ? { agentId } : {}),
                ...entry,
              })
        }
      />
    </SectionFrame>
  );
}
