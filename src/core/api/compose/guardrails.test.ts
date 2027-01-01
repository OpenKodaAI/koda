import { mkdirSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { coveredRowsOf, denylistOf, runFactsOverDb } from './guardrails';
import type { Kernel } from './types';

describe('guardrails wiring (M3 step 6, package G)', () => {
  let t: MigratedTestDb | undefined;
  afterEach(() => t?.close());

  it('reads run facts against the real schema and answers null for unknown ids', () => {
    t = migratedTestDb();
    const facts = runFactsOverDb({ db: t.db } as unknown as Kernel);
    expect(facts.forRun('run_01J0000000000000000000000A')).toBeNull();
    expect(facts.forSession('ses_01J0000000000000000000000A')).toBeNull();
    expect(facts.agentRuntime('agt_01J0000000000000000000000A')).toBeUndefined();
  });

  it('adv-m3 tools #2: an agent row that does not verify grants no permission flag', () => {
    t = migratedTestDb();
    t.db.conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at, perm_send, perm_spend, perm_delete,
           perm_publish)
         values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0, 1, 1, 1, 1)`,
      )
      .run();
    t.db.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values ('cnv_1', 'dm', 'Ada', 'agt_1', 0, 0)`,
      )
      .run();
    t.db.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values ('ses_1', 'cnv_1', 'new', 'empty', 0)`,
      )
      .run();
    const k = { db: t.db } as unknown as Kernel;
    const all = { send: true, spend: true, delete: true, publish: true };
    expect(runFactsOverDb(k, () => true).forSession('ses_1')?.flags).toEqual(all);
    expect(runFactsOverDb(k, () => false).forSession('ses_1')?.flags).toEqual({
      send: false,
      spend: false,
      delete: false,
      publish: false,
    });
  });

  it('R4127: the cap stored with a run is the delegation or origin cap of its decisions', () => {
    t = migratedTestDb();
    const { conn } = t.db;
    conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run();
    conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values ('cnv_1', 'dm', 'Ada', 'agt_1', 0, 0)`,
      )
      .run();
    conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values ('ses_1', 'cnv_1', 'new', 'empty', 0)`,
      )
      .run();
    const run = conn.prepare(
      `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
         queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode, mode_cap,
         mode_cap_from, root_run_id, queued_at, updated_at)
       values (?, 'ses_1', 'cnv_1', 'agt_1', 'task', 'system', 0, 'native', 'm', 'p', 'medium',
         'full-access', ?, ?, 'run_1', 0, 0)`,
    );
    run.run('run_1', null, null);
    run.run('run_2', 'ask', 'delegation');
    run.run('run_3', 'auto-edit', 'origin');
    expect(() => run.run('run_4', 'ask', null)).toThrow(/CHECK/);
    const facts = runFactsOverDb(
      {
        ...{ db: t.db, config: { dataDir: '/data' } },
        runTemp: { of: (runId: string) => `/temp/${runId}` },
      } as unknown as Kernel,
      () => true,
    );
    const caps = (id: string) => {
      const { delegationCap, originModeCap } = facts.forRun(id) ?? {};
      return [delegationCap, originModeCap];
    };
    expect(caps('run_1')).toEqual([null, null]);
    expect(caps('run_2')).toEqual(['ask', null]);
    expect(caps('run_3')).toEqual([null, 'auto-edit']);
  });

  it('adv-m3 tools #11: an agent narrowing in the overlay (read through M) applies at once', () => {
    t = migratedTestDb();
    t.db.conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at, perm_mode, perm_send)
         values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0, 'auto-edit', 1)`,
      )
      .run();
    t.db.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values ('cnv_1', 'dm', 'Ada', 'agt_1', 0, 0)`,
      )
      .run();
    t.db.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values ('ses_1', 'cnv_1', 'new', 'empty', 0)`,
      )
      .run();
    const k = { db: t.db } as unknown as Kernel;
    // M's read: the stored row narrowed by `perm_mode = plan` and `perm_send = 0` overlay rows.
    const narrowed = () => ({ id: 'agt_1', perm_mode: 'plan', perm_send: 0 });
    const facts = runFactsOverDb(k, () => true, narrowed).forSession('ses_1');
    expect(facts?.agentMode).toBe('plan');
    expect(facts?.flags.send).toBe(false);
    const revoked = runFactsOverDb(
      k,
      () => false,
      () => null,
    ).forSession('ses_1');
    expect(revoked?.restrictToOutputDir).toBe(true);
    expect(revoked?.outputDir).not.toBe('/out');
  });

  it('fails closed when the vault cannot verify or sign', async () => {
    const throwing = () => {
      throw new Error('not yet');
    };
    const covered = coveredRowsOf(
      {
        state: () => 'unlocked',
        prepareCovered: () => Promise.reject(new Error('not yet')),
        rowMac: throwing,
        verifyRowMac: throwing,
      } as never,
      {
        verifyStored: () => false,
        signStored: throwing,
      } as never,
    );
    expect(covered.unlocked()).toBe(true);
    expect(covered.verify('guardrail_rules', 'rul_x', Buffer.from('[]'), 'mac')).toBe(false);
    expect(() =>
      covered.sign('guardrail_rules', 'rul_x', Buffer.from('[]'), {} as never, {}),
    ).toThrow();
    await expect(covered.prepare([])).rejects.toThrow('not yet');
  });

  it.skipIf(process.platform === 'win32')(
    'L09 §5.9: a credential directory replaced by a symlink after boot is denied at its new target (R127)',
    () => {
      const dir = tempDir();
      try {
        const home = join(dir.path, 'home');
        const elsewhere = join(dir.path, 'elsewhere');
        mkdirSync(join(home, '.ssh'), { recursive: true });
        mkdirSync(elsewhere);
        const list = denylistOf({ home, platform: 'linux', dataDir: '/data', extra: () => [] });
        expect(list()).toContain(join(home, '.ssh'));
        expect(list()).not.toContain(elsewhere);
        renameSync(join(home, '.ssh'), join(home, '.ssh-old'));
        symlinkSync(elsewhere, join(home, '.ssh'));
        expect(list()).toContain(elsewhere);
      } finally {
        dir.cleanup();
      }
    },
  );
});
