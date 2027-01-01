import { useTranslation } from 'react-i18next';
import { Field, Input } from '@/design-system/primitives';
import { fromAlias } from '../lib/draft';
import { AliasField } from './AliasField';
import type { FieldsProps } from './SignInFields';

/** The name of the host and where it answers. */
export function PlaceFields({ draft, errors, onChange }: Omit<FieldsProps, 'stored'>) {
  const { t } = useTranslation('hosts');
  const wrong = (field: 'name' | 'address' | 'port') =>
    errors.includes(field) ? t(`invalid.${field}`) : undefined;
  return (
    <div className="flex flex-col gap-3">
      <AliasField
        value={draft.alias}
        isSystem={draft.transport === 'system-ssh'}
        onPick={(alias) => onChange(alias ? fromAlias(draft, alias) : { alias: '' })}
      />
      <Field label={t('form.name')} error={wrong('name')}>
        <Input
          autoComplete="off"
          value={draft.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </Field>
      <div className="flex flex-col gap-3 sm:flex-row">
        <Field
          label={t('form.address')}
          hint={t('form.addressHint')}
          error={wrong('address')}
          className="min-w-0 flex-1"
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            value={draft.address}
            onChange={(event) => onChange({ address: event.target.value })}
          />
        </Field>
        <Field label={t('form.port')} error={wrong('port')} className="sm:w-28">
          <Input
            inputMode="numeric"
            autoComplete="off"
            value={draft.port}
            onChange={(event) => onChange({ port: event.target.value.trim() })}
          />
        </Field>
      </div>
      <Field label={t('form.username')} hint={t('form.usernameHint')}>
        <Input
          autoComplete="off"
          spellCheck={false}
          value={draft.username}
          onChange={(event) => onChange({ username: event.target.value })}
        />
      </Field>
    </div>
  );
}
