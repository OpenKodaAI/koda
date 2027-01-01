import { useTranslation } from 'react-i18next';
import { useAgentView } from '@/services';

/** The name of an agent, or a word for one that this window does not know. */
export function useAgentName(agentId: string): string {
  const { t } = useTranslation('computer');
  return useAgentView(agentId).data?.name ?? t('unknownAgent');
}
