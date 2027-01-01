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
  SearchInput,
  Switch,
  Tabs,
} from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';

import { memoryKinds, type MemoryFilter } from '../lib/memory';
import { useDraft } from '../store/draft-context';
import { MemoryDialog } from './MemoryDialog';
import { PendingMemoryRow } from './PendingMemoryRow';
import { MemoryRow } from './MemoryRow';
import { SectionFrame } from './SectionFrame';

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
  return (
    <SectionFrame
      section="memory"
      actions={
        <>
          {draft.memoryEnabled && !empty ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus strokeWidth={1.75} />}
              onClick={() => setEditing('new')}
            >
              {t('memory.add')}
            </Button>
          ) : null}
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
        <EmptyState
          icon={<Mascot spec={draft.mascot} mood="sleeping" size="xl" />}
          title={t('memory.disabledTitle')}
          description={t('memory.disabledHint', { name: draft.name })}
          action={
            <Button variant="secondary" onClick={() => set('memoryEnabled', true)}>
              {t('memory.turnOn')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          <Tabs
            label={t('recall.scope')}
            value={scope}
            onValueChange={(v) => changeScope(v as typeof scope)}
            items={[
              { value: 'agent', label: draft.name, count: counts?.all },
              { value: 'workspace', label: t('recall.workspace') },
              { value: 'pending', label: t('recall.pending'), count: counts?.pending },
            ]}
          />
          {!empty && (
            <div className="flex flex-wrap items-center gap-3">
              <SearchInput
                containerClassName="w-56"
                value={filter.query}
                onValueChange={(query) => setFilter((current) => ({ ...current, query }))}
                placeholder={t('memory.search')}
              />
              <Tabs
                variant="pill"
                size="sm"
                label={t('memory.kindFilter')}
                value={filter.kind}
                onValueChange={(kind) =>
                  setFilter((current) => ({ ...current, kind: kind as MemoryFilter['kind'] }))
                }
                items={(['all', ...memoryKinds] as const).map((kind) => ({
                  value: kind,
                  label: t(`memory.kinds.${kind}`),
                  ...(!counts || scope !== 'agent' ? {} : { count: counts[kind] }),
                }))}
              />
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() =>
                  void runCommand('memory.consolidateNow', { agentId }).catch(() => undefined)
                }
              >
                {t('recall.merge')}
              </Button>
            </div>
          )}
          {page.failed ? (
            <Retry retry={page.refetch} />
          ) : page.status === 'loading' ? (
            <Skeleton lines={3} />
          ) : empty && scope === 'pending' ? (
            <EmptyState size="sm" title={t('recall.nonePending')} />
          ) : empty ? (
            <EmptyState
              icon={<Mascot spec={draft.mascot} mood="idle" size="xl" />}
              title={t('memory.emptyTitle')}
              description={t('memory.emptyHint', { name: draft.name })}
              action={
                <Button variant="primary" onClick={() => setEditing('new')}>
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
            <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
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
            <Button size="sm" disabled={page.refetching} onClick={() => void page.fetchNext()}>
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
