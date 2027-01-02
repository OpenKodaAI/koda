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
import { ClosedMethods } from './ClosedMethods';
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
  { id, regions }: CatalogueItem,
  target: AccountView | undefined,
  capabilities: Capabilities,
) {
  const site = regions?.find((region) => region.id === target?.region);
  if (!supported(method, id)) return false;
  if (method.type === 'oauth-mcp' && site?.mcp === false) return false;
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
    enabled: available(option, integration, target, capabilities),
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
  const { open, closed } = sortMethods(methods);
  const selection = open.includes(choice ?? -1) ? choice : defaultMethod(methods, target);
  const method = selection === undefined ? undefined : methods[selection]?.option;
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
        <legend className={open.length > 1 ? 'mb-2 text-sm text-fg-muted' : 'sr-only'}>
          {t('core.method')}
        </legend>
        {open.length > 1
          ? open.map((index) => {
              const option = methods[index]?.option;
              return option ? (
                <MethodOption
                  key={index}
                  option={option}
                  index={index}
                  checked={selection === index}
                  onSelect={() => {
                    setChoice(index);
                    clearConsent();
                  }}
                />
              ) : null;
            })
          : null}
        {method ? (
          <ConnectionFields
            key={selection}
            integration={integration}
            method={method}
            previous={target}
            optional={methods.some(({ option, enabled }) => enabled && hasApp(option))}
          />
        ) : null}
        {method && draft ? <PostgresFields draft={draft} onChange={setDraft} /> : null}
      </fieldset>
      <Button type="submit" variant="primary" size="lg" loading={pending} disabled={!ready}>
        {mode.kind === 'reconnect'
          ? t('attention.reconnect')
          : t('connect.continueWith', { name: integration.name })}
      </Button>
      <ClosedMethods methods={closed} />
    </form>
  );
}

/** A way in that goes through an app that the person creates at the vendor. */
function needsApp({ type, setup }: ConnectMethod) {
  return type === 'byo-oauth' || !!setup?.length;
}

/** A browser sign-in that the vendor takes from Koda itself. */
function hasApp({ type }: ConnectMethod) {
  return type === 'oauth-mcp' || type === 'oauth-pkce';
}

/** What a person can choose, and what they cannot with the reason. */
function sortMethods(methods: FormProps['methods']) {
  const open = methods.flatMap(({ enabled }, index) => (enabled ? [index] : []));
  const own = open.some((index) => {
    const option = methods[index]?.option;
    return option && needsApp(option);
  });
  // The steps to an app of one's own already say that Koda has none.
  const closed = methods.filter(
    ({ option, enabled }) =>
      !enabled && !(own && option.reason?.key === 'integrations.registration_missing'),
  );
  return { open, closed: closed.map(({ option }) => option) };
}

function defaultMethod(methods: FormProps['methods'], target?: AccountView) {
  const find = (test: (option: ConnectMethod) => boolean) => {
    const index = methods.findIndex(({ option, enabled }) => enabled && test(option));
    return index < 0 ? undefined : index;
  };
  return (
    find(({ type }) => type === target?.method) ??
    find(({ preferred }) => !!preferred) ??
    find(() => true)
  );
}
