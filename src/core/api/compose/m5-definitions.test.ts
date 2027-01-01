import { it, expect, vi } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { createDomainBus } from '../../kernel';
import {
  createIntegrationCatalogue,
  createIntegrationPolicy,
  createNativeConnectors,
} from '../../integrations';
import { nativeInventory } from './m5-native';
import { definitionSource } from './m5-definitions';

it('L16 AC 8 and L08 AC 18: expose only eligible accounts, consume the selector and recheck access before invoking', ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const { agentId, sessionId, runId } = seedToolRun(t);
  const catalogue = createIntegrationCatalogue();
  const native = createNativeConnectors({
    catalogue,
    clock: t.clock,
    transport: { send: vi.fn() },
  });
  onTestFinished(() => native.close());
  const inventory = nativeInventory({ db: t.db, catalogue, native });
  const ids = [t.ids.next('acc'), t.ids.next('acc')];
  for (const id of ids) {
    t.db.conn
      .prepare(
        "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at,is_default) VALUES(?,'github',?,'personal','personal','token',0,?)",
      )
      .run(id, id, Number(id === ids[0]));
    t.db.conn
      .prepare('INSERT INTO integration_account_agents(account_id,agent_id) VALUES(?,?)')
      .run(id, agentId);
  }
  let access = 'read';
  const untrusted = (text: string) => '[untrusted]' + text;
  const policy = createIntegrationPolicy({
    ...t,
    catalogue,
    events: createEventStore(t),
    bus: createDomainBus(),
    view: vi.fn(),
    untrusted,
    probeApi: vi.fn(),
    secrets: { peekForm: vi.fn(), claimForm: vi.fn(), deleteOwned: vi.fn() },
    signing: {
      unlocked: () => true,
      effective: () => ({ access, ask_first: 1, reply_in_place: 0 }),
      macOf: vi.fn(),
      narrowLocked: vi.fn(),
      prepare: vi.fn(),
      remove: vi.fn(),
    },
  });
  let deliveringAccountId: string | undefined;
  const source = definitionSource({
    native: inventory,
    policy,
    approved: () => [],
    scope: ({ agentId }) => ({ agentId, ...(deliveringAccountId ? { deliveringAccountId } : {}) }),
    tainted: () => true,
    untrusted,
    reply: () => ({}),
  });
  const toolName = 'github__list_repositories';
  const ctx = { agentId, runId, sessionId };
  const def = source.lookup(toolName, ctx);
  if (!def) throw new Error('missing authorized tool');
  expect(def.inputSchema.properties).toMatchObject({ koda_account: { enum: ids } });
  expect(def.description).toContain('[untrusted]');
  const totals = () => source.list({ agentId, sessionId, sessionTotals: true });
  const summary = totals().find((entry) => entry.name === toolName);
  expect(summary).toMatchObject({
    name: def.name,
    declared: def.declared,
    defaults: def.defaults,
    tokenEstimate: def.tokenEstimate,
    inputSchema: def.inputSchema,
    description: '',
  });
  expect(source.lookup(toolName, ctx)?.description).toContain('[untrusted]');
  expect(source.lookup('github__merge_pull_request', ctx)).toBeUndefined();
  const call = {
    ...ctx,
    providerCallId: null,
    stepId: t.ids.next('stp'),
    toolName,
    args: { koda_account: ids[1] },
  };
  const target = source.target(def, call);
  expect(target).toMatchObject({ accountId: ids[1], serverId: null });
  expect(source.check(def, target, call).args).toEqual({});
  expect(() =>
    source.target(def, { ...call, args: { koda_account: t.ids.next('acc') } }),
  ).toThrow();
  deliveringAccountId = ids[0];
  expect(() => source.target(def, call)).toThrow();
  deliveringAccountId = undefined;
  access = 'off';
  expect(totals()).toEqual([]);
  expect(source.list(ctx)).toEqual([]);
  expect(() => source.check(def, target, call)).toThrow();
  expect(source.list()).toHaveLength(13);
});
