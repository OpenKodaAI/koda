import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel, ProviderIcon } from '@/design-system/brands';
import { Button, toast } from '@/design-system/primitives';
import type { ProviderBrand } from '@/domain';
import { connectServer, type LocalServer } from '../lib/connect';
import { useProviderList } from '../lib/data';
import { useComputerAccounts } from '../runtimes/use-computer-accounts';

interface Found {
  id: string;
  brand: ProviderBrand;
  name: string;
  detail: string;
  /** What a press does. */
  action: string;
  busy: boolean;
  use: () => void;
}

export interface FoundHereProps {
  /** The model servers that answer; `undefined` until the first answer. */
  servers: readonly LocalServer[] | undefined;
}

/**
 * What this computer already has and Koda does not use yet: the accounts of the vendors' own
 * programs and the model servers that answer. One press puts each to work.
 */
export function FoundHere({ servers }: FoundHereProps) {
  const { t } = useTranslation('providers');
  const providers = useProviderList();
  const [using, setUsing] = useState<string>();
  const [failed, setFailed] = useState(false);
  const connected = (name: string) =>
    toast({ tone: 'success', title: t('toast.connected', { name }) });
  const accounts = useComputerAccounts(({ brand }) => connected(brandLabel(brand)));
  const has = (brand: ProviderBrand) =>
    providers.some((row) => row.brand === brand && row.status === 'connected');

  const useServer = async (server: LocalServer, name: string) => {
    setUsing(server.baseUrl);
    setFailed(false);
    const { status } = await connectServer({
      server,
      label: t('connection.title'),
      name: t('quick.server'),
    });
    setUsing(undefined);
    if (status === 'ok') connected(name);
    else setFailed(true);
  };

  const rows: Found[] = [
    ...accounts.accounts
      .filter(({ brand, state }) => state !== 'missing' && !has(brand))
      .map(({ kind, brand, name, state }) => ({
        id: kind,
        brand,
        name,
        detail: t(state === 'outdated' ? 'subscription.state.outdated' : 'quick.yourPlan'),
        action: t(state === 'outdated' ? 'subscription.action.outdated' : 'quick.use'),
        busy: accounts.pending === kind,
        use: () => accounts.use(kind),
      })),
    ...(servers ?? [])
      .filter((server) =>
        server.brand === 'ollama'
          ? !has('ollama')
          : !providers.some((row) => row.baseUrl === server.baseUrl),
      )
      .map((server) => {
        const name = server.brand === 'ollama' ? brandLabel('ollama') : t('quick.server');
        return {
          id: server.baseUrl,
          brand: server.brand,
          name,
          detail: t('quick.modelsHere', { count: server.models }),
          action: t('quick.use'),
          busy: using === server.baseUrl,
          use: () => void useServer(server, name),
        };
      }),
  ];
  const issue = accounts.issue ?? (failed ? t('quick.error') : undefined);
  return (
    <>
      {rows.length > 0 ? (
        <ul aria-label={t('quick.found')} className="-mx-3 flex flex-col">
          {rows.map(({ id, brand, name, detail, action, busy, use }) => (
            <li
              key={id}
              className="flex min-h-13 animate-fade-up items-center gap-3.5 rounded-xl px-3 transition-colors duration-(--duration-fast) hover:bg-hover"
            >
              <ProviderIcon brand={brand} size={24} label={null} color className="shrink-0" />
              <span className="shrink-0 text-base text-fg">{name}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-fg-muted">{detail}</span>
              <Button
                size="sm"
                variant="secondary"
                loading={busy}
                aria-label={`${action} · ${name}`}
                onClick={use}
              >
                {action}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {issue ? (
        <p role="alert" className="text-sm text-danger">
          {issue}
        </p>
      ) : null}
      {accounts.dialogs}
    </>
  );
}
