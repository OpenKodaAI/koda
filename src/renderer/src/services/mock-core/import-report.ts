import type { ImportReport } from '@koda/contracts/entities/storage';
import type { MockState } from './state';

/** The report of `?imported=1`: what an archive of this same workspace would leave turned off. */
export function importedReport(state: MockState): ImportReport {
  const named = (kind: string, ids: Iterable<string>, message: string) =>
    [...ids].map((id) => ({ kind, id, labelKey: `storage.import.${message}` }));
  const remote = [...state.hosts.rows.keys()].filter((id) => id !== 'hst_local');
  const custom = state.providers.connections.filter(({ baseUrl }) => baseUrl !== null);
  return {
    source: 'import',
    importedAt: new Date(state.kernel.startedAt - 60_000).toISOString(),
    disabled: [
      ...named('trusted_folder', ['/Users/ana/Projects/checkout'], 'trust_cleared'),
      ...named('automations', state.automations.rows.keys(), 'automation_paused'),
      ...named('hosts', remote, 'host_untrusted'),
      ...named(
        'agents',
        state.agents.slice(0, 1).map(({ id }) => id),
        'covered_reset',
      ),
      ...named(
        'settings',
        ['diagnostics.crashUpload.enabled', 'remote.enabled', 'updates.channel'],
        'setting_reset',
      ),
      ...named('settings', ['workspaceFolder'], 'setting_local'),
      ...named('table', ['push_subscriptions'], 'table_emptied'),
    ],
    endpoints: custom.map(({ id, baseUrl }) => ({ connectionId: id, baseUrl: String(baseUrl) })),
    devicesRevoked: 1,
  };
}

/** What "Delete everything" could not reach, for the first page after it (L02 §5.11). */
export const WIPED = [
  {
    ...{ step: 'integrations', target: 'acc_1', ok: false, integrationId: 'github' },
    ...{
      errorKey: 'integrations.revoke_manually',
      revokeUrl: 'https://github.com/settings/tokens',
    },
  },
  { step: 'hosts', target: 'win-build', ok: false, errorKey: 'host.unreachable' },
  { step: 'database', target: 'koda.db', ok: true },
];
