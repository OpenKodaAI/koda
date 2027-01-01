import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, Checkbox, Dialog } from '@/design-system/primitives';
import { legacyEntityId, useCommand, useDataLayer } from '@/services';
import {
  projectInput,
  treeInput,
  type Checkout,
  type Project,
  type RepoDetails,
} from '@/services/code';
import { CommandError } from '../shared/CommandError';

type Props = { repo: Project<RepoDetails>; worktree: Checkout; onClose: () => void };
export function WorktreeActions({ repo, worktree, onClose }: Props) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const local = useDataLayer().target !== 'pwa';
  const update = useCommand('code.updateProject');
  const create = useCommand('code.createWorktree');
  const run = useCommand('code.runWorktreeScript');
  const [removing, setRemoving] = useState(false);
  const tree = treeInput(worktree.id);
  const project = projectInput(repo.id);
  const missing = worktree.state === 'missing';
  const busy = [update, create, run].some((cmd) => cmd.state === 'pending');
  async function recreate() {
    const result = await create.run({ ...project, from: { missing: tree.worktreeId } });
    if (!result) return;
    onClose();
    void navigate(`/code/${repo.id}/changes/${legacyEntityId(result.id)}`);
  }
  async function script(kind: 'setup' | 'archive') {
    const result = await run.run({ ...tree, kind });
    if (!result) return;
    onClose();
    void navigate(
      `/code/${repo.id}/terminal?worktree=${worktree.id}&terminal=${result.terminalId}`,
    );
  }
  return (
    <section className="space-y-2 border-t border-line pt-3 text-sm">
      <h4 className="font-medium break-all">
        {worktree.name} · {worktree.branch}{' '}
        <span className="text-fg-muted">{t(`trees.${worktree.state}`)}</span>
      </h4>
      {worktree.displayPath && (
        <code className="block text-xs break-all text-fg-muted">{worktree.displayPath}</code>
      )}
      {worktree.warnings?.map((warning) => (
        <p key={warning} className="text-warning">
          {t(`trees.${warning}`)}
        </p>
      ))}
      {worktree.setupState !== 'none' && (
        <p>
          {t('review.setup')} · {t(`setup.${worktree.setupState}`)}
        </p>
      )}
      {!worktree.primary && !missing && (
        <Checkbox
          label={t('trees.keep')}
          checked={worktree.keepAfterMerge === true}
          disabled={busy}
          onCheckedChange={(keep) =>
            void update.run({ ...project, cleanup: { ...tree, keep: keep === true } })
          }
        />
      )}
      <div className="flex flex-wrap gap-2">
        {local &&
          worktree.state === 'ready' &&
          (['setup', 'archive'] as const).map(
            (kind) =>
              repo.preview?.[kind]?.approved && (
                <Button
                  size="sm"
                  key={kind}
                  disabled={busy || repo.trust !== 'trusted'}
                  onClick={() => void script(kind)}
                >
                  {t(kind === 'setup' ? 'trees.runSetup' : 'trees.runArchive')}
                </Button>
              ),
          )}
        {!worktree.primary && missing && (
          <Button
            size="sm"
            loading={create.state === 'pending'}
            disabled={busy}
            onClick={() => void recreate()}
          >
            {t('trees.recreate')}
          </Button>
        )}
        {!worktree.primary && local && (
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            disabled={busy}
            onClick={() => setRemoving(true)}
          >
            {t(missing ? 'trees.forget' : 'trees.remove')}
          </Button>
        )}
      </div>
      <CommandError error={update.error ?? create.error ?? run.error} />
      {removing && (
        <RemoveWorktree
          repo={repo}
          worktree={worktree}
          onClose={() => setRemoving(false)}
          onRemoved={onClose}
        />
      )}
    </section>
  );
}

function RemoveWorktree({ repo, worktree, onClose, onRemoved }: Props & { onRemoved: () => void }) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const remove = useCommand('code.removeWorktree');
  const [force, setForce] = useState(false);
  const [branch, setBranch] = useState(false);
  const missing = worktree.state === 'missing';
  const label = t(missing ? 'trees.forget' : 'trees.remove');
  const pending = remove.state === 'pending';
  async function submit() {
    const result = await remove.run({
      ...treeInput(worktree.id),
      ...(!missing && force ? { force: true } : {}),
      ...(!missing && branch ? { deleteBranch: true } : {}),
    });
    if (!result) return;
    onClose();
    onRemoved();
    void navigate('/code/' + repo.id);
  }
  return (
    <Dialog
      open
      title={label}
      description={t(missing ? 'trees.forgetHint' : 'trees.removeHint', { name: worktree.name })}
      size="sm"
      onOpenChange={(open) => {
        if (!pending && !open) onClose();
      }}
      closeLabel={t('common:actions.close')}
    >
      <div className="space-y-3">
        {!missing && (
          <>
            <Checkbox
              checked={force}
              onCheckedChange={(v) => setForce(v === true)}
              disabled={pending}
              label={t('trees.force')}
            />
            <Checkbox
              checked={branch}
              onCheckedChange={(v) => setBranch(v === true)}
              disabled={pending}
              label={t('trees.deleteBranch', { name: worktree.branch })}
            />
          </>
        )}
        <CommandError error={remove.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="danger" loading={pending} onClick={() => void submit()}>
            {label}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
