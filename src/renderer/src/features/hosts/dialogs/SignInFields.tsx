import { useTranslation } from 'react-i18next';
import { Field, Input, RadioGroup } from '@/design-system/primitives';
import type { DraftError, HostDraft } from '../lib/draft';

export interface FieldsProps {
  draft: HostDraft;
  errors: readonly DraftError[];
  /** A passphrase or a password is stored for this host. */
  stored: boolean;
  onChange: (patch: Partial<HostDraft>) => void;
}

/** How Koda signs in. What is typed here goes through a secure form and is not shown again. */
export function SignInFields({ draft, errors, stored, onChange }: FieldsProps) {
  const { t } = useTranslation('hosts');
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">{t('form.auth')}</span>
        <RadioGroup
          aria-label={t('form.auth')}
          value={draft.auth}
          onValueChange={(auth) => onChange({ auth })}
          options={(['agent', 'key', 'password'] as const).map((value) => ({
            value,
            label: t(`auth.${value}`),
            description: t(`auth.${value}Hint`),
          }))}
        />
      </div>
      {draft.auth === 'key' ? (
        <>
          <Field
            label={t('form.keyPath')}
            error={errors.includes('keyPath') ? t('invalid.keyPath') : undefined}
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder="~/.ssh/id_ed25519"
              className="font-mono text-xs"
              value={draft.keyPath}
              onChange={(event) => onChange({ keyPath: event.target.value })}
            />
          </Field>
          <Field label={t('form.passphrase')} hint={t('form.passphraseHint')}>
            <Input
              type="password"
              autoComplete="off"
              value={draft.passphrase}
              placeholder={stored ? t('form.stored') : undefined}
              onChange={(event) => onChange({ passphrase: event.target.value })}
            />
          </Field>
        </>
      ) : null}
      {draft.auth === 'password' ? (
        <Field label={t('form.password')} hint={t('form.passwordHint')}>
          <Input
            type="password"
            autoComplete="off"
            value={draft.password}
            placeholder={stored ? t('form.stored') : undefined}
            onChange={(event) => onChange({ password: event.target.value })}
          />
        </Field>
      ) : null}
    </div>
  );
}
