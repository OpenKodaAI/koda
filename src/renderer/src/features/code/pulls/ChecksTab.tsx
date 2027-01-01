import { RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PullRequestView as PullRequest } from '@/services/code';
import { Button } from '@/design-system/primitives';
import { sortChecks, summarizeChecks } from '../lib/merge-state';
import { useCommand } from '@/services';
import { canRerun } from '../lib/pipeline';
import { projectInput } from '@/services/code';
import { CommandError } from '../shared/CommandError';
import { CheckRow } from './CheckRow';

export interface ChecksTabProps {
  pr: PullRequest;
  host: string;
}

/** Every check, failing first, each expandable to its log. */
export function ChecksTab({ pr, host }: ChecksTabProps) {
  const { t } = useTranslation('code');
  const rerun = useCommand('code.rerunChecks');
  const blocked = rerun.state === 'pending' || !canRerun(host);
  const retry = (ids: string[]) =>
    void rerun.run({ ...projectInput(pr.repoId), ids, failedOnly: false });
  const summary = summarizeChecks(pr.checks);
  const failing = pr.checks.filter(
    (c) => !c.id.startsWith('status:') && (c.status === 'failure' || c.status === 'cancelled'),
  );

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-6 py-5">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-fg-secondary">
          {t('checks.summary', {
            passed: summary.passed,
            failed: summary.failed,
            running: summary.running,
          })}
        </p>
        <Button
          size="sm"
          variant="secondary"
          icon={<RotateCw strokeWidth={1.75} />}
          disabled={blocked || failing.length === 0}
          onClick={() => retry(failing.map((c) => c.id))}
        >
          {t('checks.rerunFailed')}
        </Button>
      </div>
      <CommandError error={rerun.error} />
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        {sortChecks(pr.checks).map((check) => (
          <CheckRow
            key={check.id}
            check={check}
            pr={pr}
            disabled={blocked || check.id.startsWith('status:')}
            onRerun={() => retry([check.id])}
          />
        ))}
      </div>
    </div>
  );
}
