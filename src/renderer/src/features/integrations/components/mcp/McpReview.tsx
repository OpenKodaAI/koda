import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, useQuery, type OutputOf } from '@/services';
import { HostName } from '@/features/hosts';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useMcpActivation } from '../../lib/mcp-activation';
import { McpAuth } from './McpAuth';
import { McpConsent } from './McpConsent';
import { McpTools } from './McpTools';
import { McpQueryState } from './McpQueryState';

type Details = OutputOf<'mcp.getServer'>;
function Enable({
  server: { id, configHash, attention, consentSummary, config },
  refresh,
}: {
  server: Details;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation('integrations');
  const consent = useCommand('mcp.consent');
  const preview = useCommand('mcp.previewTools');
  const enable = useMcpActivation();
  const [review, setReview] = useState<OutputOf<'mcp.listTools'>>();
  const error = consent.error ?? preview.error ?? enable.error;
  if (attention === 'consent')
    return consentSummary ? (
      <div className="flex flex-col gap-3">
        <McpConsent summary={consentSummary} />
        {config.headers.map((h) => (
          <code key={h.name}>{h.name}</code>
        ))}
        {consent.error && <p role="alert">{translateMessage(consent.error.messageRef)}</p>}
        <Button
          variant="primary"
          disabled={consent.state === 'pending'}
          onClick={async () => {
            await consent.run({ id, configHash });
            await refresh();
          }}
        >
          {t('mcpManage.allow')}
        </Button>
      </div>
    ) : (
      <p>{t('mcpManage.failed')}</p>
    );
  if (attention === 'auth' && config.authKind === 'oauth')
    return <McpAuth id={id} onCompleted={refresh} />;
  return (
    <div className="flex flex-col gap-3">
      <p>{t('mcpManage.previewHint')}</p>
      {error && <p role="alert">{translateMessage(error.messageRef)}</p>}
      {review ? (
        <>
          <McpTools id={id} list={review} preview />
          <Button
            variant="primary"
            loading={enable.state === 'pending'}
            onClick={async () => {
              await enable.enable(id, review.toolsHash);
              setReview(undefined);
              await refresh();
            }}
          >
            {t('common:actions.enable')}
          </Button>
        </>
      ) : (
        <Button
          loading={preview.state === 'pending'}
          onClick={async () => setReview(await preview.run({ id }))}
        >
          {t('mcpManage.preview')}
        </Button>
      )}
    </div>
  );
}
function ActiveTools({ id }: { id: string }) {
  const list = useQuery('mcp.listTools', { serverId: id });
  if (!list.data || list.status !== 'ready') return <McpQueryState query={list} />;
  return <McpTools id={id} list={list.data} refresh={list.refetch} />;
}
export function McpReview({ id }: { id: string }) {
  const { t } = useTranslation('integrations');
  const details = useQuery('mcp.getServer', { id });
  const server = details.data;
  if (!server?.config || details.status !== 'ready') return <McpQueryState query={details} />;
  const managed = server.origin === 'integration' || !!server.accountId;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <strong className="wrap-anywhere">{server.name}</strong>
      {server.config.hostId ? (
        <p>
          {t('mcpPlace.label')} <HostName id={server.config.hostId} />
        </p>
      ) : null}
      {managed || (server.enabled && server.attention !== 'consent') ? (
        <>
          {!managed && server.config.authKind === 'oauth' && <McpAuth id={id} />}
          <ActiveTools id={id} />
        </>
      ) : (
        <Enable key={server.configHash} server={server} refresh={details.refetch} />
      )}
    </div>
  );
}
