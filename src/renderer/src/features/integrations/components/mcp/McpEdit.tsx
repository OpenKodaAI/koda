import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OutputOf } from '@/services';
import { useMcpEditQuery } from '@/services/integrations';
import { draftFromConfig } from '../../lib/mcp';
import { isManaged } from '../../lib/managed';
import { McpEditor } from './McpEditor';
import { McpQueryState } from './McpQueryState';
function Edit({ server, onClose }: { server: OutputOf<'mcp.getServer'>; onClose: () => void }) {
  const { t } = useTranslation('integrations');
  const [hash] = useState(server.configHash);
  if (isManaged(server) || hash !== server.configHash)
    return <p role="alert">{t('mcpManage.changed')}</p>;
  return (
    <McpEditor
      serverId={server.id}
      expectedConfigHash={hash}
      initial={draftFromConfig(server.config)}
      onClose={onClose}
    />
  );
}
export function McpEdit({ id, onClose }: { id: string; onClose: () => void }) {
  const query = useMcpEditQuery(id);
  if (!query.data?.config || query.status !== 'ready') return <McpQueryState query={query} />;
  return <Edit server={query.data} onClose={onClose} />;
}
