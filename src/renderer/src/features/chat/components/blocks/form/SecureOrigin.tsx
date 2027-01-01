import { useAgentViews, legacyEntityId } from '@/services';
import { useBlocksT } from '../use-blocks-t';

export interface SecureOriginProps {
  /** The one origin the value may be sent to (L03 §5.4). */
  origin: string;
  /** The agent that asked for the secret. */
  agentId?: string;
}

/**
 * Where a requested secret will go and who asked for it, shown before anything is typed
 * (L03 §5.4, L08 `request_secret`). The value is sent to the Secure Form path only.
 */
export function SecureOrigin({ origin, agentId }: SecureOriginProps) {
  const { t } = useBlocksT();
  const agents = useAgentViews();
  const name = agentId
    ? agents.data?.find((agent) => agent.id === legacyEntityId(agentId))?.name
    : undefined;
  return (
    <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-fg-muted">
      <span>{t('form.secureTo')}</span>
      <span className="font-mono break-all text-fg-secondary">{origin}</span>
      {agentId ? (
        <span>· {name ? t('form.requestedBy', { name }) : t('form.requestedByUnknown')}</span>
      ) : null}
    </p>
  );
}
