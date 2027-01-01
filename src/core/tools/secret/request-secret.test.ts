import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventStore, createKernelMeta } from '../../db';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { createRedactor, createSecrets, redactingLogger, type Secrets } from '../../secrets';
import { registered } from '../ui/spec';
import { fakeCtx, recordingEvents, seedRun, type RecordedEvent } from '../ui/testing';
import { originOfHost, requestSecretTool } from './request-secret';

const VALUE = 'ghp_AGENTFORMVALUE0123456789abcdefXYZ';
const P = 'local-desktop' as const;

let t: MigratedTestDb;
let secrets: Secrets;
let events: RecordedEvent[];

function build() {
  const forms = secrets.agentForms;
  const sink = recordingEvents();
  events = sink.events;
  return requestSecretTool({ db: t.db, forms, events: sink });
}

beforeEach(async () => {
  t = migratedTestDb();
  seedRun(t.db);
  const redactor = createRedactor();
  secrets = createSecrets({
    db: t.db,
    feed: t.feed,
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    meta: createKernelMeta({ db: t.db, clock: t.clock }),
    clock: t.clock,
    ids: t.ids,
    logger: redactingLogger(t.logger, redactor),
    bridge: { call: () => Promise.reject(new KodaError('core.no_host')) },
    keyWrapper: undefined,
    dataDir: t.dir,
    homeDir: () => Promise.resolve('/home/ada'),
    platform: process.platform,
    redactor,
    scryptCost: { N: 2 ** 10, r: 8, p: 1 },
  });
  await secrets.api.vaultSetup({ method: 'passphrase', passphrase: 'correct horse battery' }, P);
});
afterEach(() => {
  secrets.close();
  t.close();
});

const flush = () => new Promise((resolve) => setImmediate(resolve));
const input = { name: 'GitHub token', purpose: 'To open the pull request', host: 'api.github.com' };

async function requested(tool: ReturnType<typeof build>, ctx = fakeCtx()) {
  const call = tool.execute(tool.input.parse(input), ctx);
  await flush();
  const block = ctx.blocks[0];
  if (block?.type !== 'form') throw new Error('no form block');
  return { call, block, ctx };
}

function resolveCode(ref: string, options: { agentId?: string; targetOrigin?: string }): string {
  try {
    secrets.store.resolve(ref, options);
    return 'ok';
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
}

describe('request_secret (L08 §5.10, L03 §5.4 agent forms)', () => {
  it('L03 AC 8: the submission is stored as a secret, the run receives only a ref, and no table, file or log holds the value', async () => {
    const tool = build();
    const { call, block } = await requested(tool);
    expect(block).toMatchObject({
      id: expect.stringMatching(/^sfm_/),
      title: 'GitHub token',
      description: 'To open the pull request',
      fields: [{ id: 'value', kind: 'secret', help: 'https://api.github.com', required: true }],
    });
    await secrets.api.submitForm({ requestId: block.id, value: VALUE }, P);
    const result = await call;
    expect(result).toEqual({
      output: { secret_ref: expect.stringMatching(/^secret:\/\/sec_/) },
      untrusted: null,
    });
    expect(JSON.stringify(result)).not.toContain(VALUE);
    expect(JSON.stringify(events)).not.toContain(VALUE);
    expect(events.map((e) => e.type)).toEqual(['input.requested', 'input.answered']);

    const ref = 'secret_ref' in result.output ? result.output.secret_ref : '';
    const row = t.db.conn
      .prepare(
        'select owner_kind, owner_id, requested_by_agent, allowed_origins from secrets where id = ?',
      )
      .get(ref.slice('secret://'.length));
    expect(row).toEqual({
      owner_kind: 'agent',
      owner_id: 'agt_1',
      requested_by_agent: 'agt_1',
      allowed_origins: '["https://api.github.com"]',
    });
    expect(
      secrets.store.resolve(ref, { agentId: 'agt_1', targetOrigin: 'https://api.github.com' }),
    ).toBe(VALUE);

    // The claimed form survives the 30-minute sweep (L03 §4.2).
    t.clock.advance(31 * 60_000);
    expect(t.db.conn.prepare('select count(*) from secrets').pluck().get()).toBe(1);

    t.db.conn.pragma('wal_checkpoint(TRUNCATE)');
    for (const name of readdirSync(t.dir)) {
      const path = join(t.dir, name);
      if (!/\.db/.test(name)) continue;
      expect(readFileSync(path).includes(Buffer.from(VALUE))).toBe(false);
    }
    const tables = t.db.conn
      .prepare("select name from sqlite_schema where type = 'table'")
      .pluck()
      .all() as string[];
    for (const table of tables) {
      const rows = t.db.conn.prepare(`select * from "${table}"`).all();
      expect(JSON.stringify(rows)).not.toContain(VALUE);
    }
    expect(JSON.stringify(t.sink.records)).not.toContain(VALUE);
  });

  it('L03 AC 24 / L08 AC 25: host is required; refused while tainted; the ref fails for another agent and another origin', async () => {
    const spec = registered(build());
    expect(spec.parse({ name: 'x', purpose: 'y' }).success).toBe(false);
    expect(spec.parse({ ...input, host: 'https://*.github.com' }).success).toBe(false);
    expect(spec.parse({ ...input, host: 'https://u:p@github.com' }).success).toBe(false);
    const availability = (taint: 'clean' | 'exposed' | 'tainted') =>
      spec.spec.available({ taint, model: { webSearch: false, vision: false }, local: true });
    expect(availability('tainted')).toBe(false);
    expect(availability('exposed')).toBe(true);
    const tool = build();
    await expect(
      tool.execute(tool.input.parse(input), fakeCtx({ taint: 'tainted' })),
    ).rejects.toMatchObject({ code: 'secret.request_tainted' });
    expect(t.db.conn.prepare('select count(*) from secure_forms').pluck().get()).toBe(0);

    const { call, block } = await requested(tool);
    await secrets.api.submitForm({ requestId: block.id, value: VALUE }, P);
    const result = await call;
    const ref = 'secret_ref' in result.output ? result.output.secret_ref : '';
    expect(resolveCode(ref, { agentId: 'agt_2', targetOrigin: 'https://api.github.com' })).toBe(
      'secret.wrong_agent',
    );
    expect(resolveCode(ref, { agentId: 'agt_1', targetOrigin: 'https://evil.example' })).toBe(
      'secret.origin_mismatch',
    );
    expect(resolveCode(ref, { agentId: 'agt_1', targetOrigin: 'http://api.github.com' })).toBe(
      'secret.origin_mismatch',
    );
    expect(resolveCode(ref, { agentId: 'agt_1', targetOrigin: 'https://api.github.com' })).toBe(
      'ok',
    );
  });

  it('L03 §5.4 step 4: the submit itself binds the value to the agent and origin (no unowned window)', async () => {
    const tool = build();
    const { call, block } = await requested(tool);
    const {
      value: { refs },
    } = await secrets.api.submitForm({ requestId: block.id, value: VALUE }, P);
    const id = (refs.value ?? '').slice('secret://'.length);
    // Read before the run's wait resumes: the binding committed with the submission.
    expect(
      t.db.conn
        .prepare('select owner_kind, owner_id, allowed_origins from secrets where id = ?')
        .get(id),
    ).toEqual({
      owner_kind: 'agent',
      owner_id: 'agt_1',
      allowed_origins: '["https://api.github.com"]',
    });
    expect(
      t.db.conn.prepare('select claimed_by from secure_forms where id = ?').pluck().get(block.id),
    ).toBe('agent:agt_1');
    await expect(call).resolves.toMatchObject({ output: { secret_ref: refs.value } });
  });

  it('an unanswered form expires after 30 minutes and the run gets no ref', async () => {
    const tool = build();
    const { call } = await requested(tool);
    t.clock.advance(30 * 60_000);
    await expect(call).resolves.toEqual({
      output: { answered: false, reason: 'expired' },
      untrusted: null,
    });
    expect(t.db.conn.prepare('select state from secure_forms').pluck().get()).toBe('expired');
  });

  it('a stopped run cancels its form; a later submission is refused', async () => {
    const tool = build();
    const { call, block, ctx } = await requested(tool);
    ctx.abort();
    await expect(call).resolves.toMatchObject({ output: { reason: 'cancelled' } });
    await expect(
      secrets.api.submitForm({ requestId: block.id, value: VALUE }, P),
    ).rejects.toMatchObject({ code: 'secure_form.answered' });
    expect(t.db.conn.prepare('select count(*) from secrets').pluck().get()).toBe(0);
  });

  it.each(['expired', 'cancelled'] as const)(
    'R5768: a form that is %s while the disk is full ends when it has room',
    async (reason) => {
      const { call, ctx } = await requested(build());
      const settled = vi.fn();
      void call.then(settled);
      const room = fullDisk(t.db);
      if (reason === 'expired') t.clock.advance(30 * 60_000);
      else ctx.abort();
      t.clock.advance(5_000);
      await flush();
      expect(settled).not.toHaveBeenCalled();
      room();
      t.clock.advance(30_000);
      await expect(call).resolves.toMatchObject({ output: { answered: false, reason } });
      expect(t.db.conn.prepare('select state from secure_forms').pluck().get()).toBe(reason);
    },
  );

  it('reads host as an exact origin', () => {
    expect(originOfHost('api.github.com')).toBe('https://api.github.com');
    expect(originOfHost('https://API.github.com:8443/')).toBe('https://api.github.com:8443');
    expect(originOfHost('http://localhost:3000')).toBe('http://localhost:3000');
    // adv-m3 tools #25: never a cleartext destination off this machine.
    expect(originOfHost('http://api.github.com')).toBeNull();
    expect(originOfHost('http://192.168.1.5:8080')).toBeNull();
    expect(originOfHost('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(originOfHost('https://github.com/path')).toBeNull();
    expect(originOfHost('ftp://github.com')).toBeNull();
    expect(originOfHost('*.github.com')).toBeNull();
    expect(originOfHost('')).toBeNull();
  });
});
