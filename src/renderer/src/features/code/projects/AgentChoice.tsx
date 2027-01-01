import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import { coreEntityId } from '@/services';
import { useAgents } from '../hooks/use-agents';

type Props = {
  label: string;
  value?: string;
  disabled?: boolean;
  onChange: (id: string | null) => void;
};
export function AgentChoice({ label, value, disabled, onChange }: Props) {
  const { t } = useTranslation('code');
  const { list } = useAgents();
  const options = list.map((agent) => ({
    value: coreEntityId('agt', agent.id),
    label: agent.name,
  }));
  return (
    <Field label={label}>
      <Select
        value={value ?? 'none'}
        disabled={disabled}
        options={[{ value: 'none', label: t('trees.none') }, ...options]}
        placeholder={t('trees.unknown')}
        onValueChange={(next) => onChange(next === 'none' ? null : next)}
      />
    </Field>
  );
}
