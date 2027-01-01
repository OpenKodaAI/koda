import { useTranslation } from 'react-i18next';
import { HostRuntimesOf, LOCAL_HOST, useHostName } from '@/features/hosts';
import type { MessageRef } from '@/domain';
import { McpRuntimes } from './McpRuntimes';

interface Props {
  /** Where the server runs; nothing for this computer. */
  hostId?: string;
  /** The refusal that led here. Its `tool` says what is missing. */
  error?: MessageRef;
}

/** The way out when Node, uv or a container engine is missing where a server runs (L15 §5.17). */
export function McpRuntimeHelp({ hostId, error }: Props) {
  const { t } = useTranslation('integrations');
  const nameOf = useHostName();
  if (error?.params?.['tool'] === 'docker')
    return <p className="text-sm">{t('mcpPlace.noDocker', { place: nameOf(hostId) })}</p>;
  if (!hostId || hostId === LOCAL_HOST) return <McpRuntimes />;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>{t('mcpPlace.noRuntime', { host: nameOf(hostId) })}</p>
      <HostRuntimesOf id={hostId} />
    </div>
  );
}
