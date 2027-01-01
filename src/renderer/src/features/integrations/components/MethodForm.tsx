import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnection, useQuery } from '@/services/data/hooks';
import type {
  AccountView,
  CatalogueItem,
  ConnectMode,
  ConnectMethod,
} from '@/services/integrations';
import { KODA_TARGET } from '@/services/target';
import { Button, ComingSoon, Skeleton } from '@/design-system/primitives';
import { supported } from '../lib/connection';
import { initialPostgres, postgresOptions, type PostgresDraft } from '../lib/postgres';
import { GithubNotice } from './GithubNotice';
import { ConnectionFields } from './ConnectionFields';
import { ConnectScopesStep } from './ConnectScopesStep';
import { MethodOption } from './MethodOption';
import { PostgresFields } from './PostgresFields';

interface Props {
  integration: CatalogueItem;
  mode: ConnectMode;
  start: (method: ConnectMethod, form: HTMLFormElement, database?: PostgresDraft) => void;
  pending: boolean;
}
type Capabilities = ReadonlySet<string> | null;

function serves(capabilities: Capabilities, ...paths: string[]) {
  return capabilities === null || paths.every((path) => capabilities.has(path));
}

function available(
  method: ConnectMethod,
  id: string,
  target: AccountView | undefined,
  capabilities: Capabilities,
) {
  if (!supported(method, id)) return false;
  if (id === 'intercom' && method.type === 'oauth-mcp' && target?.region && target.region !== 'us')
    return false;
  return (
    !method.fields?.some((field) => field.secret) ||
    serves(capabilities, 'secrets.createForm', 'secrets.submitRequested', 'secrets.cancelRequested')
  );
}

function canStart(integration: CatalogueItem, capabilities: Capabilities) {
  return (
    integration.available &&
    KODA_TARGET !== 'pwa' &&
    serves(
      capabilities,
      'integrations.connectMethods',
      'integrations.connectFlow',
      'integrations.startConnect',
      'integrations.cancelConnect',
    )
  );
}

export function MethodForm(props: Props) {
  const { integration, mode } = props;
  const { t } = useTranslation('integrations');
  const { state, capabilities } = useConnection();
  if (!canStart(integration, capabilities)) return <ComingSoon />;
  if (state !== 'ready')
    return (
      <p role="status">
        {t(state === 'reconnecting' ? 'common:core_reconnecting' : 'mcpManage.offline')}
      </p>
    );
  const target =
    mode.kind === 'reconnect'
      ? integration.accounts.find((row) => row.id === mode.accountId)
      : undefined;
  if (mode.kind === 'reconnect' && !target)
    return <ComingSoon errorKey="integrations.account_not_found" />;
  return <MethodList {...props} target={target} capabilities={capabilities} />;
}

interface TargetProps extends Props {
  target?: AccountView;
}

function MethodList({ capabilities, ...props }: TargetProps & { capabilities: Capabilities }) {
  const { integration, mode, target } = props;
  const { data, status, error, refetch } = useQuery('integrations.connectMethods', {
    id: integration.id,
    mode,
  });
  if (status === 'loading') return <Skeleton lines={3} />;
  if (status !== 'ready' || !data?.length)
    return <ComingSoon errorKey={error?.code} onRetry={refetch} />;
  const methods = data.map((option) => ({
    option,
    enabled: available(option, integration.id, target, capabilities),
  }));
  // A changed catalogue can bind the same radio index to a different set of credentials.
  return <ConnectionForm {...props} methods={methods} key={JSON.stringify(methods)} />;
}

interface FormProps extends TargetProps {
  methods: { option: ConnectMethod; enabled: boolean }[];
}

function ConnectionForm({ integration, mode, start, pending, methods, target }: FormProps) {
  const { t } = useTranslation('integrations');
  const [choice, setChoice] = useState<number>();
  const [draft, setDraft] = useState(() =>
    integration.id === 'postgres' ? initialPostgres(target?.postgres?.timeoutSeconds) : undefined,
  );
  const { selection, method } = selectedMethod(methods, target, choice);
  const single = methods.length === 1 && method && !method.reason;
  const ready = method && !pending && (!draft || postgresOptions(draft));
  function clearConsent() {
    if (draft?.confirmed) setDraft({ ...draft, confirmed: false });
  }
  return (
    <form
      className="flex flex-col gap-6"
      autoComplete="off"
      onInput={(e) => {
        if (e.target instanceof HTMLInputElement && e.target.type === 'password') clearConsent();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!method || !ready) return;
        start(method, e.currentTarget, draft);
        clearConsent();
      }}
    >
      {integration.verification === 'failed' ? (
        <p role="alert" className="text-sm text-warning">
          {t('core.failed')}
        </p>
      ) : null}
      {integration.id === 'github' ? <GithubNotice /> : null}
      <ConnectScopesStep integration={integration} account={target} />
      <fieldset className="flex min-w-0 flex-col gap-2" disabled={pending}>
        {/* One way in that works needs no choice. */}
        <legend className={single ? 'sr-only' : 'mb-2 text-sm text-fg-muted'}>
          {t('core.method')}
        </legend>
        {single
          ? null
          : methods.map(({ option, enabled }, index) => (
              <MethodOption
                key={index}
                option={option}
                index={index}
                enabled={enabled}
                checked={method === option}
                onSelect={() => {
                  setChoice(index);
                  clearConsent();
                }}
              />
            ))}
        {method ? (
          <ConnectionFields
            key={selection}
            integration={integration}
            method={method}
            previous={target}
          />
        ) : null}
        {method && draft ? <PostgresFields draft={draft} onChange={setDraft} /> : null}
      </fieldset>
      <Button type="submit" variant="primary" size="lg" loading={pending} disabled={!ready}>
        {mode.kind === 'reconnect'
          ? t('attention.reconnect')
          : t('connect.continueWith', { name: integration.name })}
      </Button>
    </form>
  );
}

function selectedMethod(methods: FormProps['methods'], target?: AccountView, choice?: number) {
  const selection = choice ?? defaultMethod(methods, target);
  const selected = methods[selection];
  return { selection, method: selected?.enabled ? selected.option : undefined };
}

function defaultMethod(methods: FormProps['methods'], target?: AccountView) {
  const previous = methods.findIndex(
    ({ option, enabled }) => enabled && option.type === target?.method,
  );
  if (previous >= 0) return previous;
  const preferred = methods.findIndex(({ option, enabled }) => enabled && option.preferred);
  return preferred >= 0 ? preferred : methods.findIndex(({ enabled }) => enabled);
}
