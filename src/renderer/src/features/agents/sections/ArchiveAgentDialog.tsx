import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ConfirmDialog, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { useDraft } from '../store/draft-context';

/** The Core answers it while the agent has a run; the dialog asks a second question then. */
const HANDLED = { handled: ['agent.busy'] };

/**
 * Archive (L10 §4.1). An agent with active runs is archived only with `cancelRuns`, so the person
 * is asked whether they stop. Any other refusal, such as the lead of a channel, is toasted for us.
 */
export function ArchiveAgentDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('agents');
  const navigate = useNavigate();
  const { coreId, name } = useDraft((state) => state.draft);
  const archive = useCommand('agents.archive', HANDLED);
  const [asked, setAsked] = useState(false);
  const busy = !asked && archive.error?.code === 'agent.busy';

  const send = async (cancelRuns: boolean) => {
    setAsked(cancelRuns);
    if (!(await archive.run({ id: coreId, ...(cancelRuns ? { cancelRuns } : {}) }))) return;
    toast({ title: t('danger.archived', { name }) });
    void navigate('/agents');
  };

  return (
    <>
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        title={t('danger.archiveConfirm', { name })}
        description={t('danger.archiveConfirmHint')}
        confirmLabel={t('danger.archiveAction')}
        cancelLabel={t('common:actions.cancel')}
        tone="neutral"
        onConfirm={() => void send(false)}
      />
      <ConfirmDialog
        open={busy}
        onOpenChange={(next) => !next && setAsked(true)}
        title={t('danger.archiveBusy', { name })}
        description={t('danger.archiveBusyHint')}
        confirmLabel={t('danger.archiveStop')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={() => void send(true)}
      />
    </>
  );
}
