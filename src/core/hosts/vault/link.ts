import type { IntegrationHostLink } from '../../integrations';
import { KodaError } from '../../kernel';
import type { DesktopVaultDeps, VaultReport } from './ports';
import type { VaultRows } from './rows';

/**
 * The host as the module of integrations sees it (L16 §5.11, L24b §5.33.3). That module decides
 * which token may leave and when; here it gets the scope from what is installed, and the index
 * learns of every entry.
 */

const REPORT = {
  none: 'ready',
  ok: 'ready',
  key_file_insecure: 'key_file_insecure',
  host_key_mismatch: 'host_key_mismatch',
  orphan_deleted: 'orphan_deleted',
} as const;

/** The automations there whose content names one of these entries. */
const SCOPE = `select distinct i.automation_id from host_installs i,
    json_each(i.facts_json, '$.refs') f
  where i.host_id = ? and i.removed_at is null and f.value ->> 'kind' = 'integration'
    and f.value ->> 'ref' in (select value from json_each(?))
  order by i.automation_id`;
/**
 * An automation there with this account in its trigger, or with an agent that may use it. What the
 * content names is less at times: an account that has to be connected again is not in it. No agent
 * gets the API credential of an account.
 */
const USES = `select 1 from host_installs i left join automations a on a.id = i.automation_id
    join integration_accounts c on c.id = @accountId
  where i.host_id = @hostId and i.removed_at is null and (a.event_account_id = c.id or @credential = 'sign-in' and exists (
    select 1 from integration_account_agents l
      join integration_grants g on g.agent_id = l.agent_id and g.integration_id = c.integration_id
     where l.account_id = c.id and g.access <> 'off' and (l.agent_id = a.agent_id
       or l.agent_id in (select value from json_each(i.facts_json, '$.agentIds')))))`;

export function integrationLink(
  deps: DesktopVaultDeps,
  rows: VaultRows,
  problems: ReadonlyMap<string, VaultReport>,
): Omit<IntegrationHostLink, 'queueDelete'> {
  const { db, clock, cores } = deps;
  const scopeOf = db.conn.prepare(SCOPE).pluck();
  const uses = db.conn.prepare(USES).pluck();

  return {
    inspect(hostId, refs) {
      if (!deps.isOn(hostId)) return undefined;
      const scope = scopeOf.all(hostId, JSON.stringify(refs)) as string[];
      return {
        ...{ hostId, encrypted: true, installed: scope.length > 0, scope },
        online: cores.current(hostId) !== undefined,
        vault: rows.lostGrants(hostId, refs)
          ? 'orphan_deleted'
          : REPORT[problems.get(hostId) ?? 'ok'],
      };
    },
    async send(hostId, payload, signal) {
      const session = cores.current(hostId);
      if (!session || !deps.isOn(hostId)) throw new KodaError('host.offline');
      if (payload.method === 'hostlink.runs.credentials') {
        await session.call.hostlink.runs.credentials(payload.input as never);
        return { ok: true };
      }
      const { input } = payload;
      const { ref, scope, value } = input;
      const oauth = input.kind === 'oauth-grant' ? input.oauth : undefined;
      const grantId = input.kind === 'copy' ? input.grantId : input.oauth.grantId;
      db.write((tx) => rows.want(tx, hostId, { ref, kind: 'integration', scope, grantId }));
      const put = {
        ...{ ref, kind: 'integration' as const, value, scope },
        ...(oauth ? { oauth: { ...oauth, client: { id: oauth.client } } } : {}),
      };
      await session.call.hostlink.vault.put(put as never);
      if (signal.aborted || cores.current(hostId) !== session) throw new KodaError('host.offline');
      db.write((tx) => rows.present(tx, hostId, { ref, scope }, clock.now()));
      return { ok: true };
    },
    rescoped(hostId, grantId, scope) {
      const wanted = [...scope].sort().join();
      return rows
        .of(hostId)
        .some(
          (row) =>
            row.grantId === grantId && row.state === 'present' && row.scope.join() !== wanted,
        );
    },
    uses: (hostId, accountId, credential) => uses.get({ hostId, accountId, credential }) === 1,
  };
}
