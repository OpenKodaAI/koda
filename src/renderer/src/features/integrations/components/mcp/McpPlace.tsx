import { useTranslation } from 'react-i18next';
import { ConnectHost, HostSelect, LOCAL_HOST, useHostName } from '@/features/hosts';
import type { McpDraft } from '../../lib/mcp';

interface Props {
  draft: McpDraft;
  set: (patch: Partial<McpDraft>) => void;
}

/** Where a server with a command runs (L15 §5.15). Nothing while there is only this computer. */
export function McpPlace({ draft: { hostId }, set }: Props) {
  const { t } = useTranslation('integrations');
  const nameOf = useHostName();
  return (
    <>
      <HostSelect
        value={hostId}
        label={t('mcpPlace.label')}
        // A folder and a sandbox are ones of the computer that they were chosen on.
        onValueChange={(next) => set({ hostId: next, sandbox: false, cwd: '' })}
      />
      {hostId === LOCAL_HOST ? null : (
        <>
          <p className="text-xs text-fg-muted">
            {t('mcpPlace.onHostHint', { host: nameOf(hostId) })}
          </p>
          <ConnectHost id={hostId} />
        </>
      )}
    </>
  );
}
