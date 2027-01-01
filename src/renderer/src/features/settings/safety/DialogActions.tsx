import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';

export interface DialogActionsProps {
  /** Id of the form that the main button submits. */
  form: string;
  label: string;
  pending: boolean;
  disabled?: boolean;
  onCancel: () => void;
}

/** Cancel and the button that submits the form of a dialog. */
export function DialogActions({ form, label, pending, disabled, onCancel }: DialogActionsProps) {
  const { t } = useTranslation();
  return (
    <>
      <Button variant="ghost" onClick={onCancel}>
        {t('common:actions.cancel')}
      </Button>
      <Button type="submit" form={form} variant="primary" loading={pending} disabled={disabled}>
        {label}
      </Button>
    </>
  );
}
