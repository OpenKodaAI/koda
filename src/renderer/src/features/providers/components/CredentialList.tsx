import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { RadioGroup, Switch } from '@/design-system/primitives';
import { useProviderLogins } from '../runtimes/use-provider-logins';
import { CredentialPlan } from '../runtimes/CredentialPlan';
import { setDefaultCredential, updateCredential } from '../lib/actions';

export interface CredentialListProps {
  provider: Provider;
}

/**
 * Every credential of a connection with more than one (L04 §5.2): the default as a radio, each
 * with "Use when at limit" (`rotateOnLimit`).
 */
export function CredentialList({ provider }: CredentialListProps) {
  const { t } = useTranslation('providers');
  const { local, logins } = useProviderLogins(provider);
  const available = (credential: Provider['credentials'][number]) =>
    credential.kind !== 'cli' || logins.some((c) => c.id === credential.id && c.status === 'ok');
  const canSelect = (credential: Provider['credentials'][number]) =>
    local && credential.status === 'ok' && available(credential);
  if (
    !provider.credentials.length ||
    (provider.credentials.length === 1 &&
      !provider.credentials.some((c) => c.kind === 'cli' || !c.isDefault))
  )
    return null;
  const current = provider.credentials.find((credential) => credential.isDefault)?.id;

  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-fg-secondary">{t('credentials.title')}</span>
      <RadioGroup
        aria-label={t('credentials.default')}
        value={current}
        onValueChange={(id) => {
          if (
            provider.credentials.some((credential) => credential.id === id && canSelect(credential))
          )
            void setDefaultCredential(provider.id, id);
        }}
        options={provider.credentials.map((credential) => ({
          value: credential.id,
          label: credential.label,
          disabled: !canSelect(credential),
          description: credential.masked ? (
            <span className="font-mono">{credential.masked}</span>
          ) : (
            t(
              credential.status === 'ok' && !available(credential)
                ? 'runtime.loginUnavailable'
                : 'runtime.state.' + credential.status,
            )
          ),
        }))}
      />
      <ul className="flex flex-col gap-1.5">
        {provider.credentials.map((credential) => (
          <li key={credential.id} className="flex flex-wrap items-center justify-between gap-2">
            <Switch
              size="sm"
              checked={credential.rotateOnLimit}
              disabled={!local || (!credential.rotateOnLimit && !available(credential))}
              onCheckedChange={(rotateOnLimit) =>
                void updateCredential(credential.id, { rotateOnLimit })
              }
              label={
                <span className="text-xs text-fg-secondary">
                  {t('credentials.rotate', { label: credential.label })}
                </span>
              }
            />
            {local && credential.kind === 'cli' && (
              <CredentialPlan brand={provider.brand} credential={credential} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
