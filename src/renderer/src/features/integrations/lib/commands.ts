import type { IntegrationAccountView, IntegrationGrantView } from '@/services/integrations';
import type { CommandPath, InputOf } from '@/services/procedures';
import { coreEntityId, legacyEntityId } from '@/services/legacy/fixture-ids';
import { runCommand } from '@/services/data/hooks';
import { getDataLayer } from '@/services/data/runtime';
import { translateMessage } from '@/shared/i18n/translate-message';
import { toast } from '@/design-system/primitives';
import { toKodaError } from '@/services/integrations';

export function refreshIntegrations(id?: string) {
  const cache = getDataLayer().cache;
  for (const entry of cache.all()) {
    if (entry.path === 'knowledge.sources') {
      cache.invalidate(entry);
      continue;
    }
    if (!entry.path.startsWith('integrations.')) continue;
    const query = entry.input as { id?: string; integrationId?: string } | undefined;
    const owner = query?.integrationId ?? query?.id;
    if (!id || !owner || owner === id) cache.invalidate(entry);
  }
}

export async function changeIntegration<P extends Extract<CommandPath, `integrations.${string}`>>(
  path: P,
  input: InputOf<P>,
) {
  try {
    const value = await runCommand(path, input);
    refreshIntegrations('id' in input ? input.id : undefined);
    return value;
  } catch (caught) {
    const error = toKodaError(caught);
    if (error.code === 'rpc.invalid_input' || error.code.endsWith('.invalid'))
      toast({ tone: 'danger', title: translateMessage(error.messageRef) });
    return undefined;
  }
}

export function setMembers(
  id: string,
  accountId: IntegrationAccountView['id'],
  agentIds: string[],
) {
  return changeIntegration('integrations.setAccountAgents', {
    id,
    accountId,
    agentIds: agentIds.map(
      (agentId) => coreEntityId('agt', agentId) as IntegrationGrantView['agentId'],
    ),
  });
}

export function accessFor(grants: IntegrationGrantView[], agentId: string): IntegrationGrantView {
  return (
    grants.find((grant) => legacyEntityId(grant.agentId) === agentId) ?? {
      agentId: coreEntityId('agt', agentId) as IntegrationGrantView['agentId'],
      access: 'off',
      askFirst: true,
      replyInPlace: false,
    }
  );
}
