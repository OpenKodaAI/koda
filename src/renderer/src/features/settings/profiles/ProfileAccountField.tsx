import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import type { GitProvider, ID, IntegrationAccount } from '@/domain';
import { Field, Link, Select } from '@/design-system/primitives';

export interface ProfileAccountFieldProps {
  provider: Exclude<GitProvider, 'local'>;
  /** The service's connected accounts; undefined while loading. */
  accounts?: IntegrationAccount[];
  value?: ID;
  onChange: (accountId: ID) => void;
  error?: string;
  /** Called before leaving for the integrations screen, to close the dialog. */
  onNavigate: () => void;
}

/** The account a profile acts through, or a way to connect one when the service has none. */
export function ProfileAccountField({
  provider,
  accounts,
  value,
  onChange,
  error,
  onNavigate,
}: ProfileAccountFieldProps) {
  const { t } = useTranslation('settings');
  const service = t(`profiles.services.${provider}`);

  if (accounts && accounts.length === 0) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg-secondary">
          {t('profiles.dialog.account')}
        </span>
        <p className="flex min-h-control-md flex-col justify-center text-xs text-fg-muted">
          <span>{t('profiles.dialog.noAccounts', { service })}</span>
          <Link asChild className="self-start">
            <RouterLink to="/integrations" onClick={onNavigate}>
              {t('profiles.dialog.connect')}
            </RouterLink>
          </Link>
        </p>
        {error ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <Field label={t('profiles.dialog.account')} error={error}>
      <Select
        value={value}
        disabled={!accounts}
        onValueChange={onChange}
        placeholder={t('profiles.dialog.account')}
        options={(accounts ?? []).map((account) => ({
          value: account.id,
          label: account.name,
          description:
            account.status === 'connected'
              ? account.handle
              : `${account.handle} · ${t(`profiles.accountStatus.${account.status}`)}`,
        }))}
      />
    </Field>
  );
}
