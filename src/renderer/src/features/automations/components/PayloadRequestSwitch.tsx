import { useTranslation } from 'react-i18next';
import { ON_THIS_COMPUTER } from '@/services';
import { SwitchRow } from './SwitchRow';

export interface PayloadRequestSwitchProps {
  kind: 'event' | 'webhook';
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * "Treat the event as the request" (L18 §3.2, §7): what a stranger sent becomes the instruction.
 * Only the person at this computer decides that, so a device sees why it cannot.
 */
export function PayloadRequestSwitch({ kind, checked, onChange }: PayloadRequestSwitchProps) {
  const { t } = useTranslation('automations');
  return (
    <SwitchRow
      label={t(`form.payload.${kind}`)}
      hint={
        <>
          {t(`form.payload.${kind}Hint`)}{' '}
          {ON_THIS_COMPUTER ? (
            <span className="text-warning">{t('form.payload.risk')}</span>
          ) : (
            t('localOnly')
          )}
        </>
      }
      checked={checked}
      disabled={!ON_THIS_COMPUTER && !checked}
      onChange={onChange}
    />
  );
}
