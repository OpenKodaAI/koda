import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/design-system/primitives';
import type { MessageRef } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { changeIntegration } from '../lib/commands';

/** "Allow on hosts" of one account (L16 §5.11). The Core asks once more before it says yes. */
export function useAllowOnHosts(id: string, accountId: string | undefined) {
  const { t } = useTranslation('integrations');
  const [risk, setRisk] = useState<{ challenge: string; message: MessageRef }>();
  const allow = async (value: boolean, challenge?: string) => {
    if (accountId === undefined) return;
    const result = await changeIntegration('integrations.setAllowOnHosts', {
      id,
      accountId: accountId as `acc_${string}`,
      allow: value,
      ...(challenge ? { challenge } : {}),
    });
    if (result && 'confirmationRequired' in result) setRisk(result);
  };
  const question: ReactNode = (
    <ConfirmDialog
      open={!!risk}
      onOpenChange={(next) => {
        if (!next) setRisk(undefined);
      }}
      title={t('core.allow')}
      description={risk ? translateMessage(risk.message) : ''}
      confirmLabel={t('core.allow')}
      cancelLabel={t('common:actions.cancel')}
      onConfirm={() => risk && allow(true, risk.challenge)}
    />
  );
  return { allow, question };
}
