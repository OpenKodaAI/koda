import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePage } from '../common/use-page';
import { Retry } from '../common/Retry';
import { useArtifactActions } from '../artifacts/use-artifact-actions';
import { FileControls } from '../artifacts/FileControls';
import { legacyEntityId, runCommand, useQuery } from '@/services';
import { useNavigate, useSearchParams } from 'react-router';
import type { Artifact, ArtifactType } from '@/domain';
import { EmptyState, Button, Skeleton } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import { ArtifactRow } from '../artifacts/ArtifactRow';
import { ArtifactsToolbar, type ArtifactView } from '../artifacts/ArtifactsToolbar';
import { ArtifactTile } from '../artifacts/ArtifactTile';
import { NewArtifactMenu, type CreatableType } from '../artifacts/NewArtifactMenu';
import { NewArtifactTiles } from '../artifacts/NewArtifactTiles';
import { useDeleteArtifacts } from '../artifacts/use-delete-artifacts';
import { ArtifactViewer } from '../artifacts/viewer/ArtifactViewer';
import {
  neighbour,
  presentTypes,
  queryArtifacts,
  totalSize,
  type ArtifactSort,
} from '../lib/artifacts';
import { useDraft } from '../store/draft-context';

import { SectionFrame } from './SectionFrame';

export function ArtifactsSection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const agentId = draft.coreId;
  const navigate = useNavigate();
  const input = { agentId, limit: 100 };
  const page = usePage('artifacts.list', input);
  const live = useQuery('artifacts.list', input);
  const rows = page.items;
  const fileActions = useArtifactActions();
  const [view, setView] = useState<ArtifactView>('grid');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<ArtifactType | 'all'>('all');
  const [sort, setSort] = useState<ArtifactSort>('updated');
  const [selected, setSelected] = useState<string[]>([]);
  const [params, setParams] = useSearchParams();
  const openId = params.get('artifact');

  const visible = useMemo(
    () => queryArtifacts(rows, { search, type, sort }),
    [rows, search, type, sort],
  );
  // Only deletion works on several files, and a host keeps its own.
  const choice = visible.filter((item) => item.hostId === undefined);
  const chosen = choice.filter((item) => selected.includes(item.id));

  const setOpenId = (id: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set('artifact', id);
        else next.delete('artifact');
        return next;
      },
      { replace: true },
    );

  const remove = useDeleteArtifacts((ids) => {
    setSelected((current) => current.filter((id) => !ids.includes(id)));
    if (openId && ids.includes(openId)) {
      const rest = visible.filter((item) => !ids.includes(item.id));
      const next = neighbour([...rest, ...visible.filter((item) => item.id === openId)], openId, 1);
      setOpenId(next && next.id !== openId ? next.id : null);
    }
  });

  // The agent makes it: its chat opens with the request written, for the person to finish and send.
  const create = (kind: CreatableType) =>
    void runCommand('conversations.create', { kind: 'dm', agentIds: [agentId] })
      .then((dm) =>
        navigate('/chat/' + legacyEntityId(dm.id), {
          state: { kodaPrefill: t('files.ask', { kind: t('artifacts.create.kinds.' + kind) }) },
        }),
      )
      .catch(() => undefined);

  const actions = {
    onOpen: (artifact: Artifact) => setOpenId(artifact.id),
    ...fileActions,
    onDelete: remove.request,
  };
  const toggle = (id: string, on: boolean) =>
    setSelected((current) => (on ? [...current, id] : current.filter((other) => other !== id)));

  return (
    <SectionFrame
      section="artifacts"
      actions={
        <>
          <FileControls agentId={agentId} manual={live.data?.liveUpdates === false} />
          {rows.length > 0 ? <NewArtifactMenu agentName={draft.name} onCreate={create} /> : null}
        </>
      }
    >
      {page.failed ? (
        <Retry retry={page.refetch} />
      ) : page.status === 'loading' ? (
        <Skeleton lines={3} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Mascot spec={draft.mascot} mood="idle" size="xl" />}
          title={t('artifacts.create.title', { name: draft.name })}
          action={<NewArtifactTiles onCreate={create} />}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <ArtifactsToolbar
            search={search}
            onSearchChange={setSearch}
            type={type}
            types={presentTypes(rows)}
            onTypeChange={setType}
            sort={sort}
            onSortChange={setSort}
            view={view}
            onViewChange={setView}
            selectedCount={chosen.length}
            selectedBytes={totalSize(chosen)}
            visibleCount={choice.length}
            onSelectAll={(all) => setSelected(all ? choice.map((item) => item.id) : [])}
            onDeleteSelected={() => remove.request(chosen)}
          />
          {visible.length === 0 ? (
            <p className="py-10 text-center text-sm text-fg-muted">{t('artifacts.noMatch')}</p>
          ) : (
            <ul
              aria-label={t('sections.artifacts')}
              className={cn(
                view === 'grid'
                  ? 'grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-x-5 gap-y-7'
                  : '-mx-3 flex flex-col',
              )}
            >
              {visible.map((artifact) =>
                view === 'grid' ? (
                  <ArtifactTile
                    key={artifact.id}
                    artifact={artifact}
                    selected={selected.includes(artifact.id)}
                    selecting={chosen.length > 0}
                    onSelectedChange={(on) => toggle(artifact.id, on)}
                    {...actions}
                  />
                ) : (
                  <ArtifactRow
                    key={artifact.id}
                    artifact={artifact}
                    selected={selected.includes(artifact.id)}
                    onSelectedChange={(on) => toggle(artifact.id, on)}
                    {...actions}
                  />
                ),
              )}
            </ul>
          )}
        </div>
      )}
      {page.hasMore && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={page.refetching}
          onClick={page.fetchNext}
        >
          {t('recall.more')}
        </Button>
      )}
      <ArtifactViewer
        artifacts={visible}
        openId={openId}
        onOpenIdChange={setOpenId}
        mascot={draft.mascot}
        agentName={draft.name}
        onDownload={actions.onDownload}
        onReveal={actions.onReveal}
        onRename={actions.onRename}
        onDelete={actions.onDelete}
      />
      {remove.dialog}
    </SectionFrame>
  );
}
