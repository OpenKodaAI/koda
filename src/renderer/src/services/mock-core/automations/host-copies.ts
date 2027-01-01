import type { HostCopies, HostWay } from '@koda/contracts/entities/automations';
import type { MockContext } from '../handlers/types';
import type { MockHost } from '../hosts/state';
import { fail } from '../kernel';
import type { StoredAutomation } from './state';

const bytesOf = (...texts: string[]) =>
  texts.reduce((sum, text) => sum + new TextEncoder().encode(text).length, 0);

/** The mock knows no program of its own that a host could sign in with, so it is a copy or nothing. */
const wayOf = (integrationId: string, allowed: boolean): HostWay =>
  integrationId === 'postgres' ? 'here' : allowed ? 'copy' : 'allow';

/** The host that may keep automations, or the reason of §5.13.1. */
function autonomous({ state }: MockContext, hostId: string): MockHost {
  const host = state.hosts.findTarget(hostId);
  // One that is not known here has none of it either.
  if (host?.mode !== 'remote-core' || !host.autonomyOn) fail('automation.host_not_autonomous');
  return host;
}

/** What would go there with it (L18 §5.13.6), and why it cannot. */
export function copiesOf(ctx: MockContext, row: StoredAutomation, hostId: string): HostCopies {
  const { state } = ctx;
  const host = autonomous(ctx, hostId);
  const { agentId, trigger } = row;
  const accounts = [...state.connections.catalogue.values()].flatMap(({ view, grants }) =>
    grants.some((grant) => grant.agentId === agentId && grant.access !== 'off')
      ? view.accounts
          .filter((one) => one.status === 'connected' && one.agentIds.some((id) => id === agentId))
          .map((one) => ({
            ...{ integrationId: view.id, accountId: one.id, label: `${one.name} · ${one.handle}` },
            way: wayOf(view.id, one.allowOnHosts),
          }))
      : [],
  );
  const refusal = (): HostCopies['refusal'] => {
    if (row.install && row.install.hostId !== hostId) return 'installed_elsewhere';
    if (row.install?.desired === 'removed') return 'removal_owed';
    if (trigger.kind === 'event' && trigger.integrationId === 'koda') return 'desktop_events';
    if (accounts.some(({ way }) => way === 'allow')) return 'integration_not_allowed_on_host';
    return row.enabled ? undefined : 'not_confirmed';
  };
  const why = refusal();
  const notes = [...state.memories.values()].filter(
    (note) => note.agentId === agentId && note.scope === 'agent' && note.status === 'active',
  );
  return {
    ...(why === undefined ? {} : { refusal: why }),
    memory: {
      entries: notes.length,
      bytes: notes.reduce((sum, { title, content }) => sum + bytesOf(title, content), 0),
    },
    knowledge: [...state.knowledge.rows.values()].flatMap(({ item }) =>
      item.agentId === agentId && item.status === 'indexed'
        ? [{ itemId: item.id, name: item.name, bytes: item.sizeBytes ?? 0, onHosts: item.hostCopy }]
        : [],
    ),
    accounts,
    servers: [...state.connections.servers.values()].flatMap(({ view, config }) =>
      view.enabled && config.hostId !== host.id ? [view.name] : [],
    ),
    models: [],
  };
}
