import { useTranslation } from 'react-i18next';
import { useConnection, useQuery } from '@/services/data/hooks';
import type {
  AccountView,
  CatalogueItem,
  ConnectMode,
  ConnectMethod,
} from '@/services/integrations';
import { KODA_TARGET } from '@/services/target';
import { ComingSoon, Skeleton } from '@/design-system/primitives';
import { supported } from '../lib/connection';
import { closedReason, type MethodChoice } from '../lib/methods';
import type { PostgresDraft } from '../lib/postgres';
import type { SecretFormId } from '@/services/secure-form';
import { ConnectionForm } from './ConnectionForm';

/** What goes with the fields: the database, or the secret that the Core took by itself. */
export interface StartExtras {
  database?: PostgresDraft;
  secretFormId?: SecretFormId;
}
export interface MethodFormProps {
  integration: CatalogueItem;
  mode: ConnectMode;
  start: (method: ConnectMethod, form: HTMLFormElement, extras?: StartExtras) => void;
  fail: (error: unknown) => void;
  pending: boolean;
  /** The person pressed the app itself: a sign-in that asks for nothing begins at once. */
  direct: boolean;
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
  if (!supported(method, id)) return false;
  const site = regions?.find((region) => region.id === target?.region);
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

export function MethodForm(props: MethodFormProps) {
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

interface TargetProps extends MethodFormProps {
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
  const methods: MethodChoice[] = data.map((option) => ({
    option,
    enabled: available(option, integration, target, capabilities),
  }));
  // A changed catalogue can bind the same radio index to a different set of credentials.
  return (
    <ConnectionForm
      {...props}
      methods={methods}
      closed={closedReason(methods, target)}
      key={JSON.stringify(methods)}
    />
  );
}
