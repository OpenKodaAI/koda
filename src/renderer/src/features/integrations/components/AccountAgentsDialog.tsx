import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, ID, IntegrationAccount } from '@/domain';
import { Button, Dialog } from '@/design-system/primitives';
import { AgentPicker } from './AgentPicker';

export interface AccountAgentsDialogProps {
  account: IntegrationAccount | null;
  agents: Agent[];
  onSave: (agentIds: ID[]) => Promise<void>;
  onClose: () => void;
}

/** Choose which agents may act through one account. */
export function AccountAgentsDialog({
  account,
  agents,
  onSave,
  onClose,
}: AccountAgentsDialogProps) {
  const { t } = useTranslation('integrations');
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<ID[]>([]);
  const [shownFor, setShownFor] = useState<ID | null>(null);

  // Start from the account's current agents each time the dialog opens for one.
  if ((account?.id ?? null) !== shownFor) {
    setShownFor(account?.id ?? null);
    setPicked(account?.agentIds ?? []);
  }

  return (
    <Dialog
      open={account !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t('accounts.agentsTitle')}
      description={account ? `${account.name} · ${account.handle}` : undefined}
      size="md"
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            onClick={async () => {
              setSaving(true);
              await onSave(picked);
              setSaving(false);
            }}
          >
            {t('common:actions.save')}
          </Button>
        </>
      }
    >
      <AgentPicker
        agents={agents}
        value={picked}
        onValueChange={setPicked}
        label={t('accounts.agentsTitle')}
      />
    </Dialog>
  );
}
