import { CircleUserRound, KeyRound, LogIn } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Button, SegmentedControl } from '@/design-system/primitives';
import { supportsSubscription, useQuery } from '@/services';
import { active, matchesProvider } from '../runtimes/installations';
import { RuntimeList } from '../runtimes/RuntimeList';
import { useProviders } from '../store';

export function cliOnly(provider: Provider) {
  return provider.brand === 'acp' || provider.brand === 'copilot';
}

/** The tab is local. Only choosing a credential changes how the provider connects. */
export function useAuthView(provider: Provider): Provider['auth'] {
  const picked = useProviders((state) => state.authView[provider.id]);
  return cliOnly(provider) ? 'subscription' : (picked ?? provider.auth);
}

export function AuthMethodControl({ provider }: { provider: Provider }) {
  const { t } = useTranslation('providers');
  const setAuthView = useProviders((state) => state.setAuthView);
  const auth = useAuthView(provider);
  const offered =
    supportsSubscription(provider.brand) && !cliOnly(provider) && provider.auth !== 'local';
  const entries = useQuery('runtimes.list', {}, { enabled: offered });
  if (!offered) return null;
  const enabled =
    provider.auth === 'subscription' ||
    (entries.status === 'ready' &&
      entries.data?.some((entry) => matchesProvider(entry, provider) && active(entry)));
  return (
    <SegmentedControl<Provider['auth']>
      size="sm"
      value={auth}
      onValueChange={(next) => setAuthView(provider.id, next)}
      aria-label={t('connection.method')}
      options={[
        {
          value: 'subscription',
          label: t('connection.subscription'),
          icon: <LogIn strokeWidth={1.75} />,
          disabled: !enabled,
          disabledHint: t(entries.status === 'unavailable' ? 'common:coming_soon' : 'runtime.labs'),
        },
        {
          value: 'api-key',
          label: t('connection.apiKey'),
          icon: <KeyRound strokeWidth={1.75} />,
        },
      ]}
    />
  );
}

export function SubscriptionAccount({ provider }: { provider: Provider }) {
  const { t } = useTranslation('providers');
  const [manage, setManage] = useState(false);
  const current = provider.credentials.find((c) => c.kind === 'cli' && c.isDefault);
  const entries = useQuery('runtimes.list', {});
  const available =
    entries.status === 'ready' && entries.data?.some((entry) => matchesProvider(entry, provider));
  const account = current?.status === 'ok';
  return (
    <>
      {current && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-inset px-3 py-2.5">
          <CircleUserRound strokeWidth={1.75} className="size-5 shrink-0 text-fg-muted" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{current.label}</span>
            <span className="truncate text-xs text-fg-muted">
              {account && provider.plan
                ? t('connection.signedInPlan', { plan: provider.plan.name })
                : account
                  ? t('connection.signedIn')
                  : t('runtime.state.' + current.status)}
            </span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={!available}
            aria-expanded={manage}
            onClick={() => setManage(!manage)}
          >
            {t('connection.switchAccount')}
          </Button>
        </div>
      )}
      {manage || !account ? <RuntimeList provider={provider} /> : null}
    </>
  );
}
