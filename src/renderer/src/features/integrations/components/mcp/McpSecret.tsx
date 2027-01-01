import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';

interface Props {
  name: string;
  label: string;
  set: boolean;
  onReplace: () => void;
  required?: boolean;
}
export function McpSecret({ name, label, set, onReplace, required = true }: Props) {
  const { t } = useTranslation('integrations');
  return set ? (
    <div className="flex flex-1 items-center gap-2 text-sm">
      <span>{t('mcpManage.set')} •••</span>
      <Button size="sm" onClick={onReplace}>
        {t('mcpManage.replace')}
      </Button>
    </div>
  ) : (
    <Input
      name={name}
      required={required}
      type="password"
      autoComplete="off"
      aria-label={label}
      placeholder={t('mcpDialog.valuePlaceholder')}
      containerClassName="flex-1"
    />
  );
}
