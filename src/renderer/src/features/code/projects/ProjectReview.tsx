import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand } from '@/services';
import {
  hasGit,
  projectInput,
  type Project,
  type RepoDetails,
  type TrustPreview,
} from '@/services/code';
import { CommandError } from '../shared/CommandError';

type ReviewProps = {
  repo: Project<RepoDetails>;
  preview: TrustPreview;
  refresh: () => void;
  disabled?: boolean;
};
export function ProjectReview({ repo, preview, refresh, disabled }: ReviewProps) {
  const { t } = useTranslation('code');
  const trust = useCommand('code.trustProject');
  const config = useCommand('code.confirmGitConfig');
  const approve = useCommand('code.approveScripts');
  const trusted = repo.trust === 'trusted';
  // Without Git nobody has a configuration to compare or to confirm again.
  const git = hasGit(repo);
  const input = projectInput(repo.id);
  const busy = disabled || [trust, config, approve].some((cmd) => cmd.state === 'pending');
  const changed = preview.changedKeys;
  const error = trust.error ?? config.error ?? approve.error;
  async function confirm() {
    const result = trusted
      ? await config.run({ ...input, gitConfigHash: preview.gitConfigHash })
      : await trust.run({ ...input, reviewHash: preview.reviewHash });
    if (!result) refresh();
  }
  async function authorize(kind: 'setup' | 'archive', hash: string) {
    const result = await approve.run({
      ...input,
      ...(kind === 'setup' ? { setupHash: hash } : { archiveHash: hash }),
    });
    if (!result) refresh();
  }
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h3 className="font-semibold">{t(trusted ? 'review.trusted' : 'review.required')}</h3>
      <code className="break-all">{preview.realpath}</code>
      <p className="text-fg-muted">{t(git ? 'review.warning' : 'folder.review')}</p>
      {!git && <p>{t('folder.undo')}</p>}
      {repo.folder?.inside && <p>{t('folder.insideReview', { name: repo.folder.inside })}</p>}
      {trusted &&
        git &&
        (changed ? (
          changed.length > 0 && (
            <div className="text-warning">
              <h4>{t('review.changed')}</h4>
              <ul>
                {changed.map((name) => (
                  <li className="font-mono break-all" key={name}>
                    {name}
                  </li>
                ))}
              </ul>
            </div>
          )
        ) : (
          <p>{t('review.noComparison')}</p>
        ))}
      <dl className="bg-surface-muted max-h-52 overflow-auto rounded-md font-mono text-xs">
        {preview.entries.map((entry, index) => (
          <div key={index} className="border-b border-line p-2 break-all">
            <dt>
              {t(`review.${entry.kind}`)} · {entry.name}
            </dt>
            <dd className="whitespace-pre-wrap text-fg-muted">{entry.display}</dd>
          </div>
        ))}
      </dl>
      {git && <code className="text-xs break-all text-fg-muted">{preview.gitConfigHash}</code>}
      {(['setup', 'archive'] as const).map((kind) => {
        const script = preview[kind];
        if (!script) return null;
        return (
          <div key={kind} className="space-y-2">
            <h4>{t(`review.${kind}`)}</h4>
            <pre className="bg-surface-muted max-h-48 overflow-auto rounded-md p-2 text-xs break-all whitespace-pre-wrap">
              {script.commands.join('\n')}
            </pre>
            {script.approved ? (
              <span className="text-success">{t('review.approved')}</span>
            ) : (
              <Button
                size="sm"
                disabled={busy || !trusted}
                onClick={() => void authorize(kind, script.hash)}
              >
                {t(kind === 'setup' ? 'review.approveSetup' : 'review.approveArchive')}
              </Button>
            )}
          </div>
        );
      })}
      <CommandError error={error} />
      <div className="flex flex-wrap gap-2">
        {(!trusted || (git && (!changed || changed.length > 0))) && (
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {t(trusted ? 'review.confirm' : 'review.trust')}
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={refresh}>
          {t('review.refresh')}
        </Button>
      </div>
    </section>
  );
}
