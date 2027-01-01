import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TAKEN_NAME, validationCases } from '../../../test/fixtures/agent-validation-table';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { AgentKnowledge } from './ports';
import { createAgents } from './agents';
import {
  DEVICE,
  LOCAL,
  PROVIDER,
  agentsHarness,
  memoryGrants,
  validForm,
  type AgentsHarness,
} from './testing';

let h: AgentsHarness;
afterEach(() => h.close());

async function codeOf(call: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof call === 'function' ? call() : call);
    return 'ok';
  } catch (error) {
    return error instanceof KodaError ? error.code : String(error);
  }
}

const count = (h: AgentsHarness) =>
  h.db.conn.prepare('select count(*) from agents').pluck().get() as number;

describe('agents.create (L10 §5.2)', () => {
  it('L10 AC 1: a second agent whose name differs only by case or accents is agent.name_taken', async () => {
    h = agentsHarness();
    await h.service.create({ form: validForm({ name: 'Zoë' }) }, LOCAL);
    expect(await codeOf(h.service.create({ form: validForm({ name: 'zoe' }) }, LOCAL))).toBe(
      'agent.name_taken',
    );
    expect(await codeOf(h.service.create({ form: validForm({ name: ' ZOË ' }) }, LOCAL))).toBe(
      'agent.name_taken',
    );
    expect(count(h)).toBe(1);
  });

  // L10 AC 3 (replay by idempotencyKey) goes through the RPC interceptor's durable store:
  // `src/core/api/compose/wiring.test.ts`.

  it('stores the agent with version 1, the §5.2 defaults, a 0700 output folder and an event', async () => {
    h = agentsHarness();
    const { value, changeSeq } = await h.service.create({ form: validForm() }, LOCAL);
    expect(value).toMatchObject({
      name: 'Rune',
      state: 'active',
      rev: 1,
      mood: 'idle',
      modelStatus: 'unknown',
      instructionsVersion: 1,
      instructions: 'You write small, well-tested changes.',
      permissions: { mode: 'ask', canSendMessages: false, audience: 'only-me' },
      limits: { taskLimit: 2, maxSteps: 60, maxRunMinutes: 30 },
      storage: { limitBytes: 5_368_709_120, usedBytes: null, status: null },
    });
    const dir = join(h.home, 'Koda', 'agents', 'rune');
    expect(value.storage.outputDir).toBe(dir);
    expect(existsSync(dir)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(changeSeq).toBe(h.feed.head());
    const names = h.db.conn.prepare('select name from events order by seq').pluck().all();
    expect(names).toContain('agent.created');
    const mac = h.db.conn.prepare('select perm_mac from agents').pluck().get();
    expect(mac).toBe('unsigned');
  });

  it('refuses an invalid form with agent.invalid carrying the step errors', async () => {
    h = agentsHarness();
    let error: unknown;
    try {
      await h.service.create({ form: validForm({ role: '', instructions: 'short' }) }, LOCAL);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(KodaError);
    expect((error as KodaError).messageRef).toEqual({
      key: 'agent.invalid',
      params: { role: 'roleRequired', instructions: 'instructionsShort' },
    });
    expect(
      await codeOf(h.service.create({ form: validForm({ providerId: 'openai' }) }, LOCAL)),
    ).toBe('agent.invalid');
  });

  it('binds knowledge in the creation transaction, retaining the draft on rollback (§5.2)', async () => {
    h = agentsHarness();
    const form = validForm({
      knowledge: [{ kind: 'link', name: 'Docs', location: 'https://x.y' }],
    });
    const draft = await h.service.saveDraft({ step: 'review', form }, LOCAL);
    const changes: string[] = [];
    let fail = true;
    const deps = {
      ...h.deps,
      knowledge: {
        prepare: async (items, caller) => {
          expect(items).toEqual(form.knowledge);
          expect(caller).toEqual(LOCAL);
          return {
            bind(tx: WriteTx, id: string) {
              expect(tx.conn.prepare('select id from agents where id=?').pluck().get(id)).toBe(id);
              tx.afterCommit(() => changes.push('created ' + id));
              if (fail) throw new KodaError('knowledge.duplicate');
            },
            async dispose() {
              changes.push('disposed');
            },
          };
        },
        copyItems(tx: WriteTx, from: string, to: string) {
          tx.afterCommit(() => changes.push('copied ' + from + ' ' + to));
        },
        deleteForAgent(tx: WriteTx, id: string) {
          tx.afterCommit(() => changes.push('cleared ' + id));
        },
        importFile() {
          throw new KodaError('core.internal');
        },
        importLink() {
          throw new KodaError('core.internal');
        },
      } satisfies AgentKnowledge,
    };
    const agents = createAgents(deps).service;
    const create = () => agents.create({ form, draftId: draft.value.id }, LOCAL);
    await expect(create()).rejects.toMatchObject({ code: 'knowledge.duplicate' });
    expect(count(h)).toBe(0);
    expect((await agents.draft(LOCAL))?.id).toBe(draft.value.id);
    expect(changes).toEqual(['disposed']);
    fail = false;
    const { value } = await create();
    expect(await agents.draft(LOCAL)).toBeNull();
    const copy = (await agents.duplicate({ id: value.id }, LOCAL)).value;
    await agents.delete({ id: copy.id, confirmName: copy.name }, LOCAL);
    expect(changes).toEqual([
      'disposed',
      'created ' + value.id,
      'disposed',
      'copied ' + value.id + ' ' + copy.id,
      'cleared ' + copy.id,
    ]);
  });

  it('L10 AC 23 (create part): a device create stores the default permissions and every grant off', async () => {
    const grants = memoryGrants();
    h = agentsHarness({ grants });
    const form = validForm({
      permissions: {
        mode: 'full-access',
        canSendMessages: true,
        canSpendMoney: true,
        canDeleteFiles: true,
        canPublish: true,
        audience: 'anyone',
      },
      tools: [{ integrationId: 'github', access: 'write', requiresApproval: false }],
    });
    const { value } = await h.service.create({ form }, DEVICE);
    expect(value.permissions).toMatchObject({
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    });
    expect(value.tools).toEqual([
      { integrationId: 'github', access: 'off', requiresApproval: false },
    ]);
    const local = await h.service.create({ form: { ...form, name: 'Ada' } }, LOCAL);
    expect(local.value.permissions.mode).toBe('full-access');
    expect(local.value.tools[0]?.access).toBe('write');
  });

  it('takes the mode default from the permissionMode setting', async () => {
    h = agentsHarness();
    h.settings.set('permissionMode', 'plan', 'local-desktop');
    const { value } = await h.service.create({ form: validForm() }, LOCAL);
    expect(value.permissions.mode).toBe('plan');
  });

  it('saves the form as a template when asked, suffixing a taken name', async () => {
    h = agentsHarness();
    await h.service.create({ form: validForm(), saveAsTemplate: { name: 'Coder' } }, LOCAL);
    await h.service.create(
      { form: validForm({ name: 'Ada' }), saveAsTemplate: { name: 'coder' } },
      LOCAL,
    );
    expect((await h.service.templates()).map((t) => t.name)).toEqual(['coder 2', 'Coder']);
  });

  it('refuses the 201st non-archived agent with agent.limit_reached', async () => {
    h = agentsHarness();
    const insert = h.db.conn.prepare(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
         output_dir, sort_key, created_at, updated_at)
       values (?, ?, ?, 'r', 's', 'circle', 'moss', ?, ?, 0, 0)`,
    );
    for (let i = 0; i < 200; i += 1) {
      const id = `agt_01JF${String(i).padStart(22, '0')}`;
      insert.run(id, `a${i}`, `a${i}`, `/x/${i}`, i);
    }
    expect(await codeOf(h.service.create({ form: validForm() }, LOCAL))).toBe(
      'agent.limit_reached',
    );
  });
});

describe('agents.validate (L10 §5.1)', () => {
  it('L10 AC 2: agents.validate returns the §5.1 errors of 40 forms, step by step', async () => {
    h = agentsHarness();
    await h.service.create({ form: validForm({ name: TAKEN_NAME }) }, LOCAL);
    // The literal table the renderer test runs too (test/fixtures/agent-validation-table.ts).
    const cases = validationCases(PROVIDER);
    expect(cases).toHaveLength(40);
    for (const { step, form, errors } of cases) {
      expect(await h.service.validate({ step, form }), `${step} ${form.name}`).toEqual({ errors });
    }
  });

  it('leaves ignoreId out of the uniqueness check', async () => {
    h = agentsHarness();
    const { value } = await h.service.create({ form: validForm() }, LOCAL);
    expect((await h.service.validate({ step: 'identity', form: validForm() })).errors).toEqual({
      name: 'nameTaken',
    });
    expect(
      (await h.service.validate({ step: 'identity', form: validForm(), ignoreId: value.id }))
        .errors,
    ).toEqual({});
  });

  it('checks model availability when the catalogue can (L04)', async () => {
    h = agentsHarness({
      catalog: {
        status: () => 'ok',
        defaultChat: () => null,
        isModelAvailable: (model) => model === 'model-a',
      },
    });
    expect(
      await h.service.validate({ step: 'brain', form: validForm({ modelId: 'gone' }) }),
    ).toEqual({
      errors: { modelId: 'modelUnavailable' },
    });
    expect(PROVIDER).toMatch(/^prv_/);
  });
});

it('L16 AC 8 reserves the actual agent id and rolls creation back when the prepared grant fails', async () => {
  let reserved = '';
  const grants = memoryGrants();
  grants.plan = (id, tools) => {
    reserved = id;
    expect(tools[0]?.access).toBe('read');
    return {
      changes: [],
      prepare: async () => null,
      apply(tx) {
        expect(tx.conn.prepare('select id from agents where id=?').pluck().get(id)).toBe(id);
        throw new KodaError('db.conflict');
      },
    };
  };
  h = agentsHarness({ grants });
  const form = validForm({
    tools: [{ integrationId: 'linear', access: 'read', requiresApproval: true }],
  });
  await expect(h.service.create({ form }, LOCAL)).rejects.toMatchObject({ code: 'db.conflict' });
  expect(reserved).toMatch(/^agt_/);
  expect(h.db.conn.prepare('select 1 from agents where id=?').get(reserved)).toBeUndefined();
});
