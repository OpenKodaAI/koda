import { Ban, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, SplitButton } from '@/design-system/primitives';
import { FixChecks } from '../shared/FixChecks';

export interface PipelineActionsProps {
  repoId: string;
  pipelineId: string;
  /** Ids of the jobs that failed. */
  failed: string[];
  active: boolean;
  busy: boolean;
  canRerunFailed: boolean;
  canRerunAll: boolean;
  onCancel: () => void;
  onRerun: (failedOnly: boolean) => void;
}

/** One filled action, the fix, when something failed. Running again is one button with a choice. */
export function PipelineActions({
  repoId,
  pipelineId,
  failed,
  active,
  busy,
  canRerunFailed,
  canRerunAll,
  onCancel,
  onRerun,
}: PipelineActionsProps) {
  const { t } = useTranslation('code');
  const icon = <RotateCw strokeWidth={1.75} />;
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      {active ? (
        <Button icon={<Ban strokeWidth={1.75} />} disabled={busy} onClick={onCancel}>
          {t('pipelines.cancel')}
        </Button>
      ) : null}
      {failed.length > 0 && canRerunAll ? (
        <SplitButton
          icon={icon}
          actionDisabled={!canRerunFailed}
          onClick={() => onRerun(true)}
          menuLabel={t('pipelines.rerunMore')}
          options={[{ value: 'all', label: t('pipelines.rerunAll'), icon }]}
          onSelect={() => onRerun(false)}
        >
          {t('pipelines.rerunFailed')}
        </SplitButton>
      ) : failed.length > 0 || active ? (
        <Button icon={icon} disabled={!canRerunFailed} onClick={() => onRerun(true)}>
          {t('pipelines.rerunFailed')}
        </Button>
      ) : (
        <Button icon={icon} disabled={!canRerunAll} onClick={() => onRerun(false)}>
          {t('pipelines.rerunAll')}
        </Button>
      )}
      {failed.length > 0 && (
        <FixChecks primary repoId={repoId} pipelineId={pipelineId} checkIds={failed} />
      )}
    </div>
  );
}
