import { CircleAlert, CircleCheck, GitMerge, GitPullRequestClosed, Loader } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCommand, useQuery } from '@/services';
import { pullInput, type PullRequestView as PullRequest, type Project } from '@/services/code';
import { CommandError } from '../shared/CommandError';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  SplitButton,
  Switch,
  toast,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { mergeState, summarizeChecks, type MergeState } from '../lib/merge-state';
import { prKey, useReviewStore, type MergeMethod } from '../store/review-store';
import { MergeChecklist } from './MergeChecklist';

export interface MergeBoxProps {
  pr: PullRequest;
  host: Project['host'];
}

const look: Record<MergeState, { icon: string; Icon: typeof GitMerge }> = {
  // A neutral card for every state: the icon carries the colour, so the side panel stays calm.
  merged: { icon: 'text-ai', Icon: GitMerge },
  closed: { icon: 'text-danger', Icon: GitPullRequestClosed },
  'changes-requested': { icon: 'text-danger', Icon: CircleAlert },
  failing: { icon: 'text-danger', Icon: CircleAlert },
  pending: { icon: 'text-warning', Icon: Loader },
  ready: { icon: 'text-success', Icon: CircleCheck },
};

const METHODS: MergeMethod[] = ['squash', 'merge', 'rebase'];

/** Whether the PR can merge, why not, and the Merge action. */
export function MergeBox({ pr, host }: MergeBoxProps) {
  const identity = JSON.stringify([
    pr.repoId,
    pr.number,
    pr.headSha,
    pr.sourceBranch,
    pr.targetBranch,
    pr.autoMerge === true,
    host,
  ]);
  return <MergeDecision key={identity} pr={pr} host={host} />;
}
function MergeDecision({ pr, host }: MergeBoxProps) {
  const { t } = useTranslation('code');
  const key = prKey(pr.repoId, pr.number);
  const method = useReviewStore((s) => s.mergeMethod[key] ?? 'squash');
  const setMergeMethod = useReviewStore((s) => s.setMergeMethod);
  const merge = useCommand('code.merge');
  const auto = useCommand('code.setAutoMerge');
  const autoReason = useId();
  const [acceptedMethod, setAcceptedMethod] = useState<MergeMethod>();
  if (acceptedMethod && acceptedMethod !== method) setAcceptedMethod(undefined);
  const [deleteBranch, setDelete] = useState(false);
  const [gone, setGone] = useState(false);
  const input = pullInput(pr.repoId, pr.number);
  const query = useQuery('code.getPull', input);
  const busy = merge.state === 'pending' || auto.state === 'pending';
  const atomic = host !== 'bitbucket';
  const needsConsent = !atomic && acceptedMethod !== method;
  const autoDisabled = auto.error?.code === 'forge.auto_merge_disabled';
  const state = mergeState(pr);
  const summary = summarizeChecks(pr.checks);
  const unavailable = state === 'ready' && pr.mergeable !== 'clean';
  // The list below says which reviews and checks are missing; only what it cannot say is written.
  const note =
    state === 'merged'
      ? t('merge.mergedTarget', { branch: pr.targetBranch })
      : unavailable
        ? t(`merge.availability.${pr.mergeable}`)
        : undefined;
  const { icon, Icon } = look[unavailable ? 'changes-requested' : state];

  const blocked =
    pr.mergeable !== 'clean' ||
    state !== 'ready' ||
    !!query.error ||
    merge.error?.code === 'forge.head_changed';
  async function doMerge() {
    if (blocked || busy || needsConsent) return;
    const result = await merge.run({
      ...input,
      method,
      deleteBranch,
      expectedHeadSha: pr.headSha,
      ...(!atomic ? { acceptNonAtomicHead: true as const } : {}),
    });
    // The branch went with the merge, so nothing is left to delete.
    if (result?.state === 'merged' && deleteBranch) setGone(true);
    if (result?.state === 'merged')
      toast({ title: t('merge.done', { number: pr.number }), tone: 'success' });
    if (!result) {
      setAcceptedMethod(undefined);
      void query.refetch();
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3">
      <div className="flex items-start gap-2.5">
        <Icon
          strokeWidth={1.75}
          className={cn(
            'mt-0.5 size-5 shrink-0',
            icon,
            state === 'pending' && 'animate-spin [animation-duration:2.4s]',
          )}
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-medium text-fg">
            {unavailable
              ? t('merge.blocked')
              : t(`merge.title.${state}`, {
                  count: state === 'failing' ? summary.failed : summary.running,
                })}
          </h3>
          {note ? <p className="text-xs text-fg-secondary">{note}</p> : null}
        </div>
      </div>
      {state === 'merged' || state === 'closed' ? null : <MergeChecklist pr={pr} />}
      {state === 'ready' || state === 'pending' ? (
        <div className="flex flex-col gap-2.5">
          {!pr.fork && (
            <Checkbox
              label={t('merge.deleteAfter', { branch: pr.sourceBranch })}
              checked={deleteBranch}
              disabled={busy || pr.autoMerge}
              onCheckedChange={(v) => setDelete(v === true)}
            />
          )}
          {!atomic && (
            <Checkbox
              label={t('merge.accept')}
              description={t('merge.risk', { sha: pr.headSha })}
              checked={!needsConsent}
              disabled={busy}
              onCheckedChange={(v) => setAcceptedMethod(v === true ? method : undefined)}
            />
          )}
          <SplitButton
            variant="primary"
            className="w-full [&>button:first-child]:flex-1"
            icon={<GitMerge strokeWidth={1.75} />}
            loading={busy}
            disabled={blocked}
            actionDisabled={needsConsent}
            onClick={() => void doMerge()}
            selected={method}
            menuLabel={t('merge.methodLabel')}
            onSelect={(value) => setMergeMethod(key, value as MergeMethod)}
            options={METHODS.map((value) => ({
              value,
              label: t(`merge.method.${value}`),
              description: t(`merge.methodHint.${value}`),
            }))}
          >
            {t(`merge.action.${method}`)}
          </SplitButton>
          <Switch
            size="sm"
            checked={pr.autoMerge === true}
            disabled={busy || !atomic || pr.state === 'draft' || autoDisabled}
            aria-describedby={auto.error ? autoReason : undefined}
            onCheckedChange={(enabled) => void auto.run({ ...input, enabled, method })}
            label={<span className="text-xs text-fg-secondary">{t('merge.whenReady')}</span>}
          />
          {auto.error && (
            <div id={autoReason}>
              <CommandError error={auto.error} />
            </div>
          )}
        </div>
      ) : null}
      {state === 'merged' && !pr.fork && !gone && <DeleteMergedBranchButton pr={pr} />}
      <CommandError error={merge.error} />
    </div>
  );
}

function DeleteMergedBranchButton({ pr }: { pr: PullRequest }) {
  const { t } = useTranslation('code');
  const remove = useCommand('code.deleteMergedBranch');
  const [confirm, setConfirm] = useState(false);
  const [removed, setRemoved] = useState(false);
  async function submit() {
    const result = await remove.run({
      ...pullInput(pr.repoId, pr.number),
      expectedSourceBranch: pr.sourceBranch,
      expectedHeadSha: pr.headSha,
      acceptNonAtomicHead: true,
    });
    if (result?.ok) {
      setRemoved(true);
      toast({ title: t('merge.branchDeleted', { branch: pr.sourceBranch }), tone: 'success' });
    }
  }
  return (
    <>
      <Button
        size="sm"
        disabled={removed || remove.state === 'pending'}
        onClick={() => setConfirm(true)}
      >
        {t('merge.deleteBranch')}
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('merge.deleteBranch')}
        description={t('merge.deleteRisk', { branch: pr.sourceBranch, sha: pr.headSha })}
        confirmLabel={t('merge.deleteBranch')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={submit}
      />
      <CommandError error={remove.error} />
    </>
  );
}
