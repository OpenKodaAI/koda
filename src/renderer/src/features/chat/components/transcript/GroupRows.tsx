import { useTranslation } from 'react-i18next';
import { AgentStack } from '@/design-system/mascots';
import { Shimmer } from '@/design-system/motion';
import type { Agent } from '@/domain';

/** Everybody reads a message to the group, and then the ones it concerns answer (L19 §5.1.1). */
export function ListeningRow({ agents }: { agents: Agent[] }) {
  const { t } = useTranslation('chat');
  return (
    <div className="flex items-center gap-3 py-1.5" role="status">
      <AgentStack agents={agents} size="md" max={6} label={null} />
      <Shimmer className="text-base">{t('transcript.listening')}</Shimmer>
    </div>
  );
}

/** Who speaks after the one that is at it, under what is being said. */
export function NextRow({ agents }: { agents: Agent[] }) {
  const { t, i18n } = useTranslation('chat');
  const names = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
    agents.map((agent) => agent.name),
  );
  return (
    <p className="flex items-center gap-2 pl-14 text-xs text-fg-muted max-md:pl-0">
      <AgentStack agents={agents} size="xs" label={null} />
      <span className="min-w-0 truncate">{t('transcript.next', { names })}</span>
    </p>
  );
}
