import { CloudDownload } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, Input, Field, Textarea, toast } from '@/design-system/primitives';
import { useCommand, useDataLayer } from '@/services';
import {
  projectInput,
  useRepoGitProfile,
  type Project,
  type SourceControlView,
} from '@/services/code';
import type { IndexActions } from '../hooks/use-index-actions';
import type { WorktreeChanges } from '../hooks/use-worktree-changes';
import { newPullInput } from '../lib/opened-pull';
import { useChangesStore } from '../store/changes-store';
import { ProjectSettings } from '../projects/ProjectSettings';
import { CodeQueryState } from '../shared/CodeQueryState';
import type { useWorktreePull } from '../hooks/use-worktree-pull';
import { CommandError, needsReview } from '../shared/CommandError';
import { CommitButton, type CommitAlternative } from './CommitButton';
import { CommitIdentity } from './CommitIdentity';
import { RecentCommits } from './RecentCommits';
import { ReplaceRemote } from './ReplaceRemote';
import { StashMenu } from './StashMenu';

export interface CommitPanelProps {
  repo: Project;
  state: SourceControlView;
  changes: WorktreeChanges;
  actions: IndexActions;
  prNumber?: number;
  pullQuery?: ReturnType<typeof useWorktreePull>['unresolved'];
  fork: boolean;
  refreshing?: boolean;
}

export function CommitPanel({
  repo,
  state,
  changes,
  actions,
  prNumber,
  pullQuery,
  fork,
  refreshing,
}: CommitPanelProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const layer = useDataLayer();
  const worktreeId = state.worktreeId;
  const message = useChangesStore((s) => s.messages[worktreeId] ?? '');
  const setMessage = useChangesStore((s) => s.setMessage);
  const { profile } = useRepoGitProfile(repo);
  const commit = useCommand('code.commit');
  const push = useCommand('code.push');
  const fetch = useCommand('code.fetch');
  const stash = useCommand('code.stash');
  const create = useCommand('code.createPull');
  const commands = { commit, push, fetch, stash, create };
  const [last, setLast] = useState<keyof typeof commands>();
  const error = last ? commands[last].error : undefined;
  const [dismissed, dismiss] = useState<typeof error>();
  const busy = actions.busy || Object.values(commands).some((cmd) => cmd.state === 'pending');
  const [draft, setDraft] = useState<{ head: string; title: string; body: string; base: string }>();
  const head = state.recentCommits[0]?.sha ?? state.branch;
  const pull = draft?.head === head ? draft : { head, ...newPullInput(state) };
  const waiting = changes.stage === 'create-pr' && pullQuery;
  // Once offered, the form outlives a refresh of the lists. Only Create waits for them.
  const [offered, setOffered] = useState(false);
  if (changes.stage === 'create-pr' && !waiting && !offered) setOffered(true);
  const creating = changes.stage === 'create-pr' && (!waiting || offered);
  const total = changes.staged.length + changes.unstaged.length;
  const locked = busy || !!refreshing;

  async function save(amend = false, withPush = false) {
    if (!message.trim() || !changes.staged.length || (withPush && fork)) return;
    setLast('commit');
    const result = await commit.run({
      worktreeId,
      message,
      ...(amend ? { amend: true } : {}),
      ...(withPush ? { push: true } : {}),
      idempotencyKey: layer.newKey(),
    });
    if (!result) return;
    if (useChangesStore.getState().messages[worktreeId] === message) setMessage(worktreeId, '');
    toast({
      title: amend
        ? t('commit.amended', { sha: result.sha.slice(0, 7) })
        : t('commit.committed', { count: changes.staged.length }),
      tone: 'success',
    });
  }
  async function send(forceWithLease = false) {
    if (fork) return;
    setLast('push');
    const input = { worktreeId, ...(forceWithLease ? { forceWithLease } : {}) };
    if (await push.run({ ...input, idempotencyKey: layer.newKey() }))
      toast({ title: t('commit.pushed', { branch: state.branch }), tone: 'success' });
  }
  async function primary() {
    if (locked) return;
    switch (changes.stage) {
      case 'stage':
        return actions.apply('stage', changes.unstaged);
      case 'commit':
        return save();
      case 'push':
        return send();
      case 'create-pr': {
        if (!creating || waiting || fork || !pull.title.trim() || !pull.base.trim()) return;
        setLast('create');
        const pr = await create.run({
          worktreeId,
          title: pull.title,
          body: pull.body,
          base: pull.base.trim(),
        });
        if (pr) toast({ title: t('commit.prCreated', { number: pr.number }), tone: 'success' });
        return;
      }
      case 'view-pr':
        if (prNumber) void navigate(`/code/${repo.id}/pulls/${prNumber}`);
    }
  }
  async function alternative(value: CommitAlternative) {
    if (locked) return;
    if (value === 'commit-push') return save(false, true);
    if (value === 'amend') return save(true);
    if (!total) return;
    setLast('stash');
    if (await stash.run({ worktreeId }))
      toast({ title: t('commit.stashed', { count: total }), tone: 'success' });
  }
  return (
    <div className="flex max-h-[70%] shrink-0 flex-col gap-2 overflow-y-auto border-t border-line p-3">
      <div className="flex items-center justify-between gap-1">
        <StashMenu
          id={worktreeId}
          disabled={locked}
          canStash={total > 0}
          onStash={() => void alternative('stash')}
        />
        <Button
          size="sm"
          variant="ghost"
          icon={<CloudDownload strokeWidth={1.75} />}
          disabled={locked}
          onClick={() => {
            setLast('fetch');
            void fetch.run(projectInput(repo.id));
          }}
        >
          {t('commit.fetch')}
        </Button>
      </div>
      {waiting && (!creating || waiting.status !== 'loading') && <CodeQueryState query={waiting} />}
      {creating ? (
        <div className="space-y-2">
          <Field label={t('commit.pullTitle')}>
            <Input
              maxLength={1024}
              value={pull.title}
              disabled={busy}
              onChange={(e) => setDraft({ ...pull, title: e.target.value })}
            />
          </Field>
          <Field label={t('commit.pullBody')}>
            <Textarea
              minRows={2}
              maxRows={5}
              autoGrow
              maxLength={131072}
              value={pull.body}
              disabled={busy}
              onChange={(e) => setDraft({ ...pull, body: e.target.value })}
            />
          </Field>
          <Field label={t('commit.base')}>
            <Input
              maxLength={256}
              value={pull.base}
              disabled={busy}
              onChange={(e) => setDraft({ ...pull, base: e.target.value })}
            />
          </Field>
        </div>
      ) : waiting ? null : (
        <Textarea
          autoGrow
          minRows={3}
          maxRows={8}
          value={message}
          maxLength={65536}
          aria-label={t('commit.message')}
          placeholder={t('commit.placeholder', { branch: state.branch })}
          onChange={(event) => setMessage(worktreeId, event.target.value)}
          className="text-sm"
        />
      )}
      <CommitIdentity repo={repo} />
      {(!waiting || creating) && (
        <CommitButton
          stage={changes.stage}
          busy={busy}
          fork={fork}
          stagedCount={changes.staged.length}
          ahead={state.ahead}
          prNumber={prNumber}
          disabled={
            !!refreshing ||
            !!waiting ||
            (creating && (!pull.title.trim() || !pull.base.trim())) ||
            (changes.stage === 'commit' && !message.trim())
          }
          onPrimary={() => void primary()}
          onAlternative={(value) => void alternative(value)}
        />
      )}
      {changes.stage === 'commit' && !message.trim() && (
        <p className="text-center text-xs text-fg-muted">{t('commit.needsMessage')}</p>
      )}
      {fork && <p className="text-xs text-fg-muted">{t('commit.fork')}</p>}
      <CommandError error={error} />
      <ReplaceRemote
        branch={state.branch}
        defaultBranch={repo.defaultBranch}
        behind={state.behind}
        error={error}
        busy={locked || fork}
        onReplace={() => void send(true)}
      />
      {needsReview(error) && error !== dismissed && (
        <ProjectSettings
          repoId={repo.id}
          changed={error?.code === 'code.git_config_changed'}
          onClose={() => dismiss(error)}
        />
      )}
      {creating && profile?.handle && (
        <p className="px-1.5 text-xs text-fg-muted">
          {t('profile.openingAs', { handle: profile.handle })}
        </p>
      )}
      <RecentCommits commits={state.recentCommits} />
    </div>
  );
}
