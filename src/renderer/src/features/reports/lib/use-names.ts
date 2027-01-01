import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, Model } from '@/domain';
import {
  coreEntityId,
  coreModelId,
  useAgentViews,
  useModelViews,
  useProviderViews,
  type ProviderUsageRow,
  type UsageBreakdownRow,
} from '@/services';

export type Names = ReturnType<typeof useNames>;

/**
 * Agents, models and connections by the id a report uses, and the words for the rows that have none
 * (L21 §5.9.4): work of no agent, work outside a project, and what was deleted.
 */
export function useNames() {
  const { t } = useTranslation('reports');
  const { data: agents } = useAgentViews();
  const { data: models } = useModelViews();
  const { data: providers } = useProviderViews();
  return useMemo(() => {
    const agentById = new Map<string, Agent>(
      agents?.map((agent) => [coreEntityId('agt', agent.id), agent]),
    );
    const modelById = new Map<string, Model>(models?.map((row) => [coreModelId(row.id), row]));
    const brands = new Map(providers?.map((row) => [coreEntityId('prv', row.id), row.brand]));
    return {
      agent: (id: string | null) => (id === null ? undefined : agentById.get(id)),
      agentName: (id: string | null) =>
        id === null ? t('names.system') : (agentById.get(id)?.name ?? t('names.deletedAgent')),
      model: (id: string) => modelById.get(id),
      modelName: (id: string | null) =>
        id === null || id === 'none'
          ? t('names.noModel')
          : (modelById.get(id)?.name ?? id.slice(id.indexOf(':') + 1)),
      /** A model id starts with the id of its connection. */
      brandOf: (modelId: string) => brands.get(modelId.split(':')[0] ?? ''),
      agentRow: (row: UsageBreakdownRow) =>
        row.id === 'system' ? t('names.system') : (row.label ?? t('names.deletedAgent')),
      modelRow: (row: UsageBreakdownRow) =>
        row.id === 'none'
          ? t('names.noModel')
          : (row.label ?? modelById.get(row.id)?.name ?? row.sublabel ?? row.id),
      projectRow: (row: UsageBreakdownRow) =>
        row.id === 'none' ? t('filters.noProject') : (row.label ?? t('names.removedProject')),
      providerRow: (row: ProviderUsageRow) =>
        row.id === 'device' ? t('names.device') : (row.label ?? t('names.removedProvider')),
    };
  }, [agents, models, providers, t]);
}
