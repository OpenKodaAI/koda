import { createEventStore, createKernelMeta } from '../../db';
import { createDomainBus, KodaError } from '../../kernel';
import { canonicalRow, createSecrets, liveCoveredEntries, type Secrets } from '../../secrets';
import { createIntegrationCatalogue, integrationViews } from '../catalogue';
import type { GrantDeps } from './ports';
import type { IdGenerator, Logger } from '../../kernel';

type Setup = Pick<GrantDeps, 'db' | 'feed' | 'clock'> & {
  ids: IdGenerator;
  logger: Logger;
  dir: string;
};
export async function bootPolicy(t: Setup) {
  const events = createEventStore(t);
  const secrets: Secrets = createSecrets({
    ...t,
    events,
    meta: createKernelMeta(t),
    platform: 'linux',
    dataDir: t.dir,
    homeDir: async () => t.dir,
    keyWrapper: undefined,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    scryptCost: { N: 1024, r: 8, p: 1 },
  });
  for (const entry of liveCoveredEntries('linux')) secrets.coveredRows.register(entry);
  await secrets.vault.ready();
  await secrets.rowMac.start();
  const vault = secrets.vault;
  const catalogue = createIntegrationCatalogue();
  const deps: GrantDeps = {
    ...t,
    bus: createDomainBus(),
    events,
    catalogue,
    view: (key) => integrationViews(catalogue, new Map()).find((x) => x.id === key)!,
    signing: {
      unlocked: () => vault.state() === 'unlocked',
      prepare: (changes) => vault.prepareCovered(changes),
      effective(table, key) {
        const row = t.db.conn
          .prepare('select * from integration_grants where grant_key=?')
          .get(key) as Record<string, string | number> | undefined;
        return row && vault.effectiveCovered(table, row);
      },
      macOf(table, key, values, tx, ticket) {
        const entry = secrets.coveredRows.get(table)!;
        return vault.rowMac(
          table,
          key,
          canonicalRow(entry, { [entry.key[0] ?? 'id']: key, ...values }),
          tx,
          ticket,
        );
      },
      narrowLocked(tx, table, key, values, actor) {
        for (const [col, value] of Object.entries(values))
          vault.narrowCovered(tx, table, key, col, value, actor);
      },
      async remove(keys, actor, commit) {
        return t.db.write((tx) => {
          for (const item of keys(tx.conn)) vault.revokeCovered(tx, item.table, item.key, actor);
          return commit(tx);
        });
      },
    },
  };
  return { deps, secrets };
}
export function seed(t: Setup) {
  t.db.write(({ conn }) => {
    const put = conn.prepare('insert into kernel_meta(key,value,updated_at) values(?,?,0)');
    put.run('instance.id', JSON.stringify(t.ids.ulid()));
    put.run('data.epoch', JSON.stringify(t.ids.ulid()));
  });
}
