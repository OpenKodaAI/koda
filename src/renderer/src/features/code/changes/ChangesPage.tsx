import { FileDiff, Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import { EmptyState } from '@/design-system/primitives';
import { useCommand, useConversationViews, useDataLayer, useProfile, useQuery } from '@/services';
import {
  hasGit,
  lastValue,
  treeInput,
  type Checkout,
  type Project,
  type RepoDetails,
  type SourceControlView,
} from '@/services/code';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { useAgents } from '../hooks/use-agents';
import { useRepo } from '../hooks/use-repo';
import { useWorktreePull } from '../hooks/use-worktree-pull';
import { useWorktreeChanges } from '../hooks/use-worktree-changes';
import { useIndexActions } from '../hooks/use-index-actions';
import { useChangesStore } from '../store/changes-store';
import { DiffViewer } from '../diff/DiffViewer';
import { CodeFrame } from '../shared/CodeFrame';
import { CodeQueryState } from '../shared/CodeQueryState';
import { CommandError } from '../shared/CommandError';
import { WorktreeActions } from '../projects/WorktreeActions';
import { RepoPanel } from '../shared/RepoPanel';
import { BranchRow } from './BranchRow';
import { ChangeNotes } from './ChangeNotes';
import { ChangesSkeleton } from './ChangesSkeleton';
import { CleanWorktree } from './CleanWorktree';
import { CommitPanel } from './CommitPanel';
import { FileList, type FileSelection } from './FileList';
import { WorktreePanel } from './WorktreePanel';

type Props = { repo: Project<RepoDetails>; worktree: Checkout };
export function ChangesPage() {
  const { repoId = '', worktreeId = '' } = useParams();
  const { t } = useTranslation('code');
  const { repo, worktree } = useRepo(repoId, worktreeId);
  const folder = repo && !hasGit(repo);
  usePageTab({
    title: (folder ? repo.name : worktree?.name) ?? t('tabs.changes'),
    icon: folder ? <Folder strokeWidth={1.75} /> : <FileDiff strokeWidth={1.75} />,
  });
  return (
    <CodeFrame repoId={repoId} tab="changes" worktreeId={worktreeId}>
      {!repo ? (
        <ChangesSkeleton />
      ) : worktree ? (
        <Source key={worktree.id} repo={repo} worktree={worktree} />
      ) : (
        <EmptyState
          className="h-full"
          icon={
            <Mascot
              spec={{ seed: 'no-wt', shape: 'bean', hue: 'sky', accessory: 'none' }}
              size="xl"
            />
          }
          title={t('changes.missing')}
          description={t('changes.missingHint')}
        />
      )}
      {repo && (
        <RightPanelContent>
          {worktree ? <WorktreePanel repo={repo} worktree={worktree} /> : <RepoPanel repo={repo} />}
        </RightPanelContent>
      )}
    </CodeFrame>
  );
}

function Source({ repo, worktree }: Props) {
  const active = useChangesStore((s) => s.setActiveWorktree);
  useEffect(() => {
    active(repo.id, worktree.id);
  }, [active, repo.id, worktree.id]);
  const ready = worktree.state === 'ready';
  const source = useQuery('code.sourceControl', treeInput(worktree.id), { enabled: ready });
  if (!ready)
    return (
      <div className="p-4">
        <WorktreeActions repo={repo} worktree={worktree} onClose={() => undefined} />
      </div>
    );
  if (source.status === 'loading') return <ChangesSkeleton />;
  const state = lastValue(source);
  if (!state) return <CodeQueryState query={source} />;
  return (
    <>
      <CodeQueryState query={source} />
      <Changes
        repo={repo}
        worktree={worktree}
        state={state}
        refreshing={source.refetching || !!source.error}
      />
    </>
  );
}

function Changes({
  repo,
  worktree,
  state,
  refreshing,
}: Props & { state: SourceControlView; refreshing: boolean }) {
  const { t } = useTranslation('code');
  const { pull, unresolved } = useWorktreePull(worktree);
  const number = worktree.pullRequestNumber ?? pull?.number;
  const fork = worktree.originPullHead === 'fork';
  const changes = useWorktreeChanges(state, !!number, fork);
  const actions = useIndexActions(worktree.id);
  const [selected, setSelected] = useState<FileSelection>();
  const files = [...changes.staged, ...changes.unstaged];
  const index = Math.max(
    0,
    files.findIndex((file) => file.path === selected?.path && file.staged === selected.staged),
  );
  const current = files[index];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @lg/code:flex-row @lg/code:overflow-visible">
      <aside
        className="max-@lg/code:border-b flex shrink-0 flex-col border-line @lg/code:w-60 @lg/code:border-r @4xl/code:w-[280px]"
        aria-label={t('changes.files', { count: files.length })}
      >
        <BranchRow
          branch={state.branch}
          baseBranch={state.baseBranch}
          ahead={state.ahead}
          behind={state.behind}
          added={worktree.added}
          removed={worktree.removed}
        />
        {state.polling && <p className="px-3 py-1 text-xs text-fg-muted">{t('changes.polling')}</p>}
        {state.truncated && (
          <p className="px-3 py-1 text-xs text-warning">{t('changes.truncated')}</p>
        )}
        {current ? (
          <FileList actions={actions} changes={changes} selected={current} onSelect={setSelected} />
        ) : (
          <p className="flex-1 px-3 py-4 text-xs text-fg-muted">{t('changes.noFiles')}</p>
        )}
        <CommitPanel
          repo={repo}
          state={state}
          fork={fork}
          actions={actions}
          changes={changes}
          prNumber={number}
          pullQuery={unresolved}
          refreshing={refreshing}
        />
      </aside>
      <div className="max-@lg/code:h-[70vh] max-@lg/code:flex-none flex min-w-0 flex-1 flex-col">
        {current ? (
          <SelectedDiff
            key={String(current.staged) + current.path}
            repo={repo}
            worktree={worktree}
            file={current}
            notes={state.notes}
            onPrev={index > 0 ? () => setSelected(files[index - 1]) : undefined}
            onNext={index < files.length - 1 ? () => setSelected(files[index + 1]) : undefined}
          />
        ) : (
          <CleanWorktree />
        )}
      </div>
    </div>
  );
}

type SelectedProps = Props & {
  file: SourceControlView['changes'][number];
  notes: SourceControlView['notes'];
  onPrev?: () => void;
  onNext?: () => void;
};
function SelectedDiff({ repo, worktree, file, notes, onPrev, onNext }: SelectedProps) {
  const { path, staged } = file;
  const input = treeInput(worktree.id);
  const diff = useQuery('code.diff', { ...input, path, staged });
  const hosts = useQuery('code.listHosts', {});
  const local =
    useDataLayer().target !== 'pwa' &&
    hosts.data?.some((host) => host.id === repo.hostId && host.kind === 'local');
  const add = useCommand('code.addNote');
  const user = useProfile();
  const conversations = useConversationViews();
  const { byId } = useAgents();
  const session = conversations.data?.find((c) => c.worktreeId === worktree.id);
  const agentName = byId.get(session?.agentIds[0] ?? '')?.name;
  const shown = lastValue(diff);
  if (!shown) return <CodeQueryState query={diff} />;
  return (
    <>
      <CodeQueryState query={diff} />
      <CommandError error={add.error} />
      <DiffViewer
        file={shown}
        className="flex-1"
        cacheKey={`${worktree.id}:${staged}:${path}`}
        userName={user.data?.name ?? ''}
        editor={
          local && file.status !== 'deleted'
            ? {
                worktreeId: worktree.id,
                revealOnly: file.revealOnly === true || shown.revealOnly === true,
              }
            : undefined
        }
        onPrev={onPrev}
        onNext={onNext}
        renderNotes={(side, line) => {
          const here = notes.filter(
            (note) => note.path === path && note.side === side && note.line === line,
          );
          return here.length ? (
            <ChangeNotes scope={input.worktreeId} notes={here} agentName={agentName} />
          ) : null;
        }}
        onAddNote={async (side, line, body) =>
          !!(await add.run({ scope: input.worktreeId, path, side, line, body }))
        }
      />
    </>
  );
}
