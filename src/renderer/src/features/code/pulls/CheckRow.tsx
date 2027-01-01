import { ChevronRight, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PullRequestView } from '@/services/code';
import type { Check } from '@/domain';
import { Button } from '@/design-system/primitives';
import { Collapse } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import { formatDuration } from '@/shared/lib/format';
import { hasLog } from '../lib/pipeline';
import { FixChecks } from '../shared/FixChecks';
import { CheckGlyph } from '../shared/CheckGlyph';
import { LogView } from '../shared/LogView';

export interface CheckRowProps {
  check: Check;
  pr: PullRequestView;
  disabled: boolean;
  onRerun: () => void;
}

/** A check with its status; expands to a log excerpt with retry and agent actions. */
export function CheckRow({ check, onRerun, pr, disabled }: CheckRowProps) {
  const { t } = useTranslation('code');
  const failed = check.status === 'failure';
  const [open, setOpen] = useState(failed);
  const busy = check.status === 'running' || check.status === 'queued';

  return (
    <div className={cn('border-b border-line last:border-b-0', failed && 'bg-danger-soft/40')}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex h-11 w-full items-center gap-3 px-4 text-left hover:bg-hover"
      >
        <ChevronRight
          strokeWidth={1.75}
          className={cn(
            'size-3.5 shrink-0 text-fg-muted transition-transform duration-(--duration-fast)',
            open && 'rotate-90',
          )}
        />
        <CheckGlyph status={check.status} size={15} />
        <span className="text-sm font-medium text-fg">{check.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">
          {check.detail ?? t(`checkStatus.${check.status}`)}
        </span>
        <span className="shrink-0 font-mono text-xs text-fg-muted tabular">
          {check.durationSeconds ? formatDuration(check.durationSeconds) : '—'}
        </span>
      </button>
      <Collapse open={open}>
        <div className="flex flex-col gap-2.5 px-4 pb-4 pl-11">
          {check.log ? (
            <LogView lines={check.log.split('\n')} className="max-h-80" label={check.name} />
          ) : (
            <p className="rounded-lg bg-inset px-3 py-2 text-xs text-fg-muted">
              {t('checks.noLog')}
            </p>
          )}
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              icon={<RotateCw strokeWidth={1.75} />}
              disabled={busy || disabled}
              onClick={onRerun}
            >
              {t('checks.rerun')}
            </Button>
            {failed && hasLog(check.id) && (
              <FixChecks
                repoId={pr.repoId}
                number={pr.number}
                agentId={pr.fixAgentId}
                checkIds={[check.id]}
              />
            )}
          </div>
        </div>
      </Collapse>
    </div>
  );
}
