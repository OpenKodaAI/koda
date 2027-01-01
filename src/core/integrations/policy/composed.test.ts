import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import * as z from 'zod';
import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createSettingsRepository } from '../../db';
import {
  createAgents,
  nodeAgentFs,
  noConversations,
  noRuns,
  noSkills,
  noTrustedFolders,
  settingsOverDb,
  unknownModels,
} from '../../agents';
import { createBudgets } from '../../guardrails';
import { createIntegrationPolicy } from '..';
import { bootPolicy, seed } from './testing';
const local = { principal: 'local-desktop', clientId: 'desk' } as const;

it('L10 AC 6 and L16 AC 8 copy a live agent-day budget and signed grants in one writer', async () => {
  const t = migratedTestDb();
  seed(t);
  const { deps, secrets } = await bootPolicy(t);
  try {
    const passphrase = t.ids.ulid();
    await secrets.vault.setup({ method: 'passphrase', passphrase }, local.principal);
    await secrets.rowMac.load();
    const id = 'github',
      a = t.ids.next('acc');
    t.db.conn
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,is_default,connected_at,auth_method) values(?,?,?,'Ada','ada',1,0,'token')",
      )
      .run(a, id, a);
    const policy = createIntegrationPolicy({
      ...deps,
      secrets: secrets.store,
      probeApi: async () => {
        throw new Error('unexpected probe');
      },
      logger: t.logger,
      untrusted: (text) => text,
    });
    const values = z.record(z.string(), z.union([z.number(), z.string(), z.null()]));
    const budgets = createBudgets({
      ...t,
      events: deps.events,
      vault: deps.signing,
      zone: { zone: () => 'UTC' },
      spend: undefined,
      cost: { isLocal: () => true, maxNextCallCost: () => ({ micro: 0 }) },
      covered: {
        async prepare(changes) {
          const raw = await deps.signing.prepare(changes);
          return {
            sign: (table, key, row, tx) =>
              deps.signing.macOf(table, key, values.parse(row), tx, raw),
          };
        },
      },
    });
    const home = join(t.dir, 'home');
    mkdirSync(home);
    const agents = createAgents({
      ...t,
      dataDir: join(t.dir, 'data'),
      fs: nodeAgentFs(async () => home, process.platform),
      settings: settingsOverDb({
        ...t,
        settings: createSettingsRepository(t),
        agentLocale: () => 'en',
      }),
      events: deps.events,
      conversations: noConversations,
      runs: noRuns,
      budgets,
      grants: policy.agentGrants,
      skills: noSkills,
      catalog: unknownModels,
      trust: noTrustedFolders,
    }).service;
    const created = await agents.create(
      {
        form: {
          templateId: null,
          name: 'Reviewer',
          role: 'Developer',
          description: 'Inspect changes.',
          mascot: { seed: 'check', shape: 'circle', hue: 'moss', accessory: 'none' },
          providerId: t.ids.next('prv'),
          modelId: 'model-a',
          effort: 'medium',
          instructions: 'Read and explain changes clearly.',
          tools: [{ integrationId: id, access: 'read', requiresApproval: true }],
          skills: [],
          disabledSkills: [],
          knowledge: [],
        },
      },
      local,
    );
    const agentId = created.value.id;
    const tool = {
      id,
      agentId,
      name: 'list_repositories',
      schema: { type: 'object', properties: {} },
    };
    expect(policy.route(tool, {}, false).accountId).toBe(a);
    await budgets.set({ scope: 'agent-day', agentId, limitMicroUsd: 10_000_000 }, local.principal);
    const copy = await agents.duplicate({ id: agentId }, local);
    const duplicate = { ...tool, agentId: copy.value.id };
    expect(policy.route(duplicate, {}, false).accountId).toBe(a);
    expect(
      t.db.conn
        .prepare('select limit_micro_usd from budgets where agent_id=?')
        .pluck()
        .get(copy.value.id),
    ).toBe(10_000_000);
    await policy.setAgentAccess({ id, agentId, access: 'off', askFirst: true }, local);
    expect(policy.expose(tool)).toBeNull();
    expect(policy.expose(duplicate)?.accountIds).toEqual([a]);
    await expect(
      agents.update(
        { id: agentId, rev: created.value.rev, patch: { tools: created.value.tools } },
        local,
      ),
    ).rejects.toMatchObject({ code: 'db.conflict' });
    await policy.setScopeEnabled({ id, scopeId: 'repo:read', enabled: false }, local);
    expect(policy.expose(duplicate)).toBeNull();
    await policy.setScopeEnabled({ id, scopeId: 'repo:read', enabled: true }, local);
    expect(policy.expose(duplicate)?.accountIds).toEqual([a]);
  } finally {
    secrets.close();
    t.close();
  }
});
