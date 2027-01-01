import { it, expect, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createIntegrationCatalogue, createNativeConnectors } from '../../integrations';
import { nativeInventory } from './m5-native';

it('L16 AC 1 and L08 AC 18: build the forge inventory offline, without granting later native paths or leaking account data', ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const catalogue = createIntegrationCatalogue();
  const send = vi.fn();
  const native = createNativeConnectors({ catalogue, clock: t.clock, transport: { send } });
  onTestFinished(() => native.close());
  const inventory = nativeInventory({ db: t.db, catalogue, native });
  expect([...inventory.list()]).toEqual([]);
  const insert = t.db.conn
    .prepare(`INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
 VALUES(?,?,'private-alias','personal','personal','token',0)`);
  for (const id of [
    'retired-integration',
    'github',
    'gitlab',
    'vercel',
    'bitbucket',
    'intercom',
    'dropbox',
  ])
    insert.run(t.ids.next('acc'), id);
  expect(inventory.index('retired-integration').size).toBe(0);
  const all = [...inventory.list()];
  expect(all).toHaveLength(24);
  expect(inventory.index('gitlab').has('gitlab__push_branch')).toBe(false);
  expect(new Set(all.map((x) => x.integrationId))).toEqual(new Set(['github', 'gitlab']));
  const item = inventory.index('github').get('github__merge_pull_request');
  expect(item?.row.risk).toContain('write');
  expect(item?.row.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(item?.row.tool.inputSchema.properties).toHaveProperty('pull_number');
  expect(JSON.stringify(all)).not.toMatch(/koda_account|private-alias|personal/);
  expect(send).not.toHaveBeenCalled();
  t.db.conn.exec("DELETE FROM integration_accounts WHERE integration_id='github'");
  expect(inventory.index('github').size).toBe(0);
  expect([...inventory.list()]).toHaveLength(11);
});
