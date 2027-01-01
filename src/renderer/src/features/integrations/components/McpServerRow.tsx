import { translateMessage } from '@/shared/i18n/translate-message';
import { useHostName } from '@/features/hosts';
import { McpRuntimeHelp } from './mcp/McpRuntimeHelp';
import { McpAuth } from './mcp/McpAuth';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { pillAction } from '../lib/pill';
import { useIntegrations } from '../store';
import { BrandTile } from './BrandTile';
import { CatalogRow } from './CatalogRow';
import { McpRowMenu, type Panel, type ServerRow } from './McpRowMenu';
import { ServerReview } from './mcp/ServerReview';
import { isManaged, useServerOwner } from '../lib/managed';
import { McpEdit } from './mcp/McpEdit';

export interface McpServerRowProps {
  server: ServerRow;
}
function RowAction({ server, open }: { server: ServerRow; open: (panel: Panel) => void }) {
  const { t } = useTranslation('integrations');
  const start = useCommand('mcp.start');
  const openLog = useIntegrations((state) => state.openLog);
  const { id, name } = server;
  if (server.attention === 'runtime-missing')
    return (
      <Button size="sm" className={pillAction} onClick={() => open('runtime')}>
        {t('mcpManage.runtime')}
      </Button>
    );
  if (server.attention === 'auth' && isManaged(server))
    return <AccountAction accountId={server.accountId} review={() => open('review')} />;
  if (server.attention === 'auth')
    return (
      <Button size="sm" className={pillAction} onClick={() => open('signIn')}>
        {t('mcpManage.signIn')}
      </Button>
    );
  if (server.attention || !server.enabled)
    return (
      <Button className={pillAction} size="sm" onClick={() => open('review')}>
        {t(server.attention || isManaged(server) ? 'mcpManage.review' : 'common:actions.enable')}
      </Button>
    );
  if (server.starting)
    return <span className="text-sm text-fg-muted">{t('mcpManage.starting')}</span>;
  if (server.status === 'error')
    return (
      <Button size="sm" className={pillAction} onClick={() => openLog(id)}>
        {t('mcp.viewLog')}
      </Button>
    );
  if (server.status === 'stopped')
    return (
      <Button
        size="sm"
        className={pillAction}
        aria-label={t('mcpRow.startLabel', { name })}
        loading={start.state === 'pending'}
        onClick={async () => {
          if (await start.run({ id }))
            toast({ tone: 'success', title: t('toast.mcpStarted', { name }) });
        }}
      >
        {t('mcpRow.start')}
      </Button>
    );
  return (
    <span className="pointer-events-none flex items-center gap-1.5 px-2 text-sm text-fg-muted">
      <Check strokeWidth={2} className="size-3.5" aria-hidden />
      {t('mcp.status.running')}
    </span>
  );
}

export function McpServerRow({ server }: McpServerRowProps) {
  const { t } = useTranslation('integrations');
  const openLog = useIntegrations((state) => state.openLog);
  const [panel, setPanel] = useState<Panel>();
  const close = () => setPanel(undefined);
  const { id, name, hostId } = server;
  const nameOf = useHostName();
  const endpoint = hostId
    ? t('mcpRow.onHost', { host: nameOf(hostId), endpoint: server.endpoint })
    : server.endpoint;
  const failure = server.errorRef ? translateMessage(server.errorRef) : server.error;
  const description =
    server.status === 'error'
      ? (failure ?? t('mcp.status.error'))
      : server.status === 'stopped'
        ? t('mcpRow.stopped', { endpoint })
        : t('mcpRow.running', { count: server.toolCount, endpoint });
  return (
    <>
      <CatalogRow
        tile={<BrandTile brand="mcp" size="lg" />}
        name={name}
        description={<span title={endpoint}>{server.starting ? endpoint : description}</span>}
        tone={server.status === 'error' ? 'danger' : server.attention ? 'warning' : undefined}
        onOpen={() => openLog(id)}
        openLabel={t('mcpRow.openLabel', { name })}
        extra={
          <McpRowMenu server={server} open={setPanel} onViewLog={(item) => openLog(item.id)} />
        }
        action={<RowAction server={server} open={setPanel} />}
      />
      {panel && (
        <Dialog
          open
          size="lg"
          onOpenChange={(next) => !next && close()}
          title={t('mcpManage.' + panel) + ' · ' + name}
          closeLabel={t('common:actions.close')}
        >
          {panel === 'runtime' ? (
            <McpRuntimeHelp hostId={server.hostId} error={server.errorRef} />
          ) : panel === 'signIn' && !isManaged(server) ? (
            <McpAuth id={id} />
          ) : panel === 'review' || isManaged(server) ? (
            <ServerReview
              id={id}
              managed={isManaged(server)}
              accountId={server.accountId}
              onManage={close}
            />
          ) : (
            <McpEdit id={id} onClose={close} />
          )}
        </Dialog>
      )}
    </>
  );
}

function AccountAction({ accountId, review }: { accountId?: string; review: () => void }) {
  const { t } = useTranslation('integrations');
  const { owner } = useServerOwner(accountId);
  return (
    <Button size="sm" className={pillAction} onClick={owner?.reconnect ?? review}>
      {t(
        !owner
          ? 'mcpManage.review'
          : owner.alternative
            ? 'noResults.addMcp'
            : 'attention.reconnect',
      )}
    </Button>
  );
}
