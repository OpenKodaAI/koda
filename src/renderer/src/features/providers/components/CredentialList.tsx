import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider, ProviderCredential } from '@/domain';
import { Switch } from '@/design-system/primitives';
import { useProviderLogins } from '../runtimes/use-provider-logins';
import { CredentialPlan } from '../runtimes/CredentialPlan';
import { setDefaultCredential, updateCredential } from '../lib/actions';

export interface CredentialListProps {
  provider: Provider;
}

/**
 * The credentials of a connection with more than one (L04 §5.2), one row each: the default as a
 * radio, and whether it takes over when another is at its limit (`rotateOnLimit`).
 */
export function CredentialList({ provider }: CredentialListProps) {
  const { t } = useTranslation('providers');
  const group = useId();
  const { local, logins } = useProviderLogins(provider);
  const available = (credential: ProviderCredential) =>
    credential.kind !== 'cli' || logins.some((c) => c.id === credential.id && c.status === 'ok');
  if (
    !provider.credentials.length ||
    (provider.credentials.length === 1 &&
      !provider.credentials.some((c) => c.kind === 'cli' || !c.isDefault))
  )
    return null;

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-3 pb-1 text-sm text-fg-muted">
        <span>{t('credentials.title')}</span>
        <span aria-hidden>{t('credentials.atLimit')}</span>
      </div>
      <div role="radiogroup" aria-label={t('credentials.default')} className="flex flex-col">
        {provider.credentials.map((credential) => (
          <div key={credential.id} className="flex min-h-12 items-center gap-3">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input
                type="radio"
                name={group}
                checked={credential.isDefault}
                disabled={!local || credential.status !== 'ok' || !available(credential)}
                onChange={() => void setDefaultCredential(provider.id, credential.id)}
                className="peer sr-only"
              />
              <span
                aria-hidden
                className="flex size-4 shrink-0 items-center justify-center rounded-full border border-fg-faint bg-control transition-colors duration-(--duration-fast) peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:opacity-40 peer-checked:[&>span]:scale-100"
              >
                <span className="size-1.5 scale-0 rounded-full bg-accent-fg transition-transform duration-(--duration-fast)" />
              </span>
              <span className="truncate text-base text-fg">{credential.label}</span>
              <span className="truncate text-sm text-fg-muted">
                {credential.masked ? (
                  <span className="font-mono text-xs">{credential.masked}</span>
                ) : (
                  t(
                    credential.status === 'ok' && !available(credential)
                      ? 'runtime.loginUnavailable'
                      : `runtime.state.${credential.status}`,
                  )
                )}
              </span>
            </label>
            {local && credential.kind === 'cli' ? (
              <CredentialPlan brand={provider.brand} credential={credential} />
            ) : null}
            <Switch
              size="sm"
              checked={credential.rotateOnLimit}
              disabled={!local || (!credential.rotateOnLimit && !available(credential))}
              onCheckedChange={(rotateOnLimit) =>
                void updateCredential(credential.id, { rotateOnLimit })
              }
              aria-label={t('credentials.rotate', { label: credential.label })}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
