import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import type { PullFrame } from './pull';
import { providersHarness } from './test-harness';

const LOCAL = { principal: 'local-desktop' as const };

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;

beforeEach(() => {
  db = migratedTestDb();
  h = providersHarness(db);
  h.providers.start({ safeMode: false });
});
afterEach(async () => {
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

const f = () => h.providers.facade;
const connections = () =>
  db.db.conn.prepare('select count(*) from provider_connections').pluck().get() as number;

async function ollama() {
  const row = f()
    .list({}, LOCAL)
    .find((p) => p.brand === 'ollama');
  if (!row) throw new Error('no ollama row');
  f().addCredential({ connectionId: row.id, kind: 'local', label: 'This Mac' }, LOCAL);
  await h.providers.settled();
  return row.id;
}

describe('local discovery (L04 §5.7)', () => {
  it('L04 AC 17: a server on loopback is reported; nothing listening → empty, no connection created', async () => {
    await h.providers.settled();
    const before = connections();
    h.net.state.discovered = [];
    expect((await f().discoverLocal({}, LOCAL)).value).toEqual({ found: [] });
    expect(connections()).toBe(before);

    h.net.state.discovered = [
      { server: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: 2 },
      { server: 'ollama', baseUrl: 'http://localhost:11434', models: 2 },
      { server: 'lmstudio', baseUrl: 'http://127.0.0.1:1234', models: 1 },
      { server: 'ollama', baseUrl: 'http://192.168.1.9:11434', models: 4 },
    ];
    const out = await f().discoverLocal({}, LOCAL);
    expect(out.value.found).toEqual([
      { brand: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: 2 },
      { brand: 'custom', baseUrl: 'http://127.0.0.1:1234', models: 1 },
    ]);
    expect(connections()).toBe(before);
  });

  it('a local connection is connected while its server answered the last discovery round', async () => {
    h.net.state.discovered = [{ server: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: 2 }];
    const id = await ollama();
    await f().discoverLocal({}, LOCAL);
    expect(h.providers.directory.isConnected(id)).toBe(true);
    h.net.state.discovered = [];
    await f().discoverLocal({}, LOCAL);
    expect(h.providers.directory.isConnected(id)).toBe(false);
  });
});

describe('pull a model (L04 §5.7)', () => {
  async function frames(jobId: string): Promise<PullFrame[]> {
    const out: PullFrame[] = [];
    const stream = f().pullProgress(jobId, undefined);
    const reading = (async () => {
      for await (const frame of stream) out.push(frame);
    })();
    await h.jobs.run();
    await reading;
    return out;
  }

  it('L04 AC 18: pullModel relays progress and syncs on success', async () => {
    const id = await ollama();
    h.net.state.pullReports = [
      { completedBytes: 10, totalBytes: 100 },
      { completedBytes: 100, totalBytes: 100 },
    ];
    h.net.state.listing = [{ slug: 'llama3.2:3b', thinking: true }];
    const { value } = f().pullModel({ connectionId: id, slug: 'llama3.2:3b' }, LOCAL);
    const seen = await frames(value.jobId);
    const snapshots = seen.flatMap((s) => (s.type === 'snapshot' ? [s.value] : []));
    expect(snapshots[0]).toMatchObject({ status: 'queued' });
    expect(snapshots.map((s) => s.completedBytes)).toContain(10);
    expect(snapshots.at(-1)).toMatchObject({
      status: 'done',
      completedBytes: 100,
      totalBytes: 100,
    });
    expect(seen.at(-1)).toEqual({ type: 'end', reason: 'completed' });
    expect(h.net.calls.filter((c) => c.method === 'listModels').length).toBeGreaterThan(0);
    expect(h.providers.directory.model(`${id}:llama3.2:3b`)).toMatchObject({ available: true });
  });

  it('a failed pull ends failed with provider.pull_failed and no sync', async () => {
    const id = await ollama();
    const listed = h.net.calls.filter((c) => c.method === 'listModels').length;
    h.net.state.pullError = new KodaError('provider.local_unreachable');
    const { value } = f().pullModel({ connectionId: id, slug: 'x' }, LOCAL);
    const seen = await frames(value.jobId);
    const last = seen.flatMap((s) => (s.type === 'snapshot' ? [s.value] : [])).at(-1);
    expect(last).toMatchObject({ status: 'failed', error: { code: 'provider.pull_failed' } });
    expect(h.net.calls.filter((c) => c.method === 'listModels').length).toBe(listed);
  });

  async function hangingPull() {
    const id = await ollama();
    const listed = h.net.calls.filter((c) => c.method === 'listModels').length;
    h.net.state.pullHang = true;
    const { value } = f().pullModel({ connectionId: id, slug: 'big' }, LOCAL);
    const run = h.jobs.run();
    await expect.poll(() => h.net.state.pullSignals.length).toBe(1);
    const signal = h.net.state.pullSignals[0];
    if (!signal) throw new Error('pull not started');
    return { jobId: value.jobId, run, signal, listed };
  }

  it('a running pull is cancelled through its job: the request is aborted, no sync', async () => {
    const { jobId, run, signal, listed } = await hangingPull();
    expect(signal.aborted).toBe(false);
    expect(h.providers.cancelPull(jobId)).toBe(true);
    await run;
    expect(signal.aborted).toBe(true);
    expect(h.jobs.port.snapshot(jobId)).toMatchObject({ status: 'cancelled' });
    expect(h.net.calls.filter((c) => c.method === 'listModels').length).toBe(listed);
    // Not a live pull any more; an unknown id is refused the same way.
    expect(h.providers.cancelPull(jobId)).toBe(false);
    expect(h.providers.cancelPull('job_01JF0000000000000000000099')).toBe(false);
  });

  it('providers.cancelPull answers { ok } for a live pull and rpc.not_found after (L04 §5.7)', async () => {
    const { jobId, run, signal } = await hangingPull();
    const local = { principal: 'local-desktop' as const };
    expect(h.providers.facade.cancelPull({ jobId }, local).value).toEqual({ ok: true });
    await run;
    expect(signal.aborted).toBe(true);
    expect(() => h.providers.facade.cancelPull({ jobId }, local)).toThrow(
      expect.objectContaining({ code: 'rpc.not_found' }),
    );
  });

  it('a job cancelled in the queue also stops the running pull (storage cancel path)', async () => {
    const { jobId, run, signal } = await hangingPull();
    h.jobs.port.cancel(jobId);
    await run;
    expect(signal.aborted).toBe(true);
    expect(h.jobs.port.snapshot(jobId)).toMatchObject({ status: 'cancelled' });
  });

  it('core.stopping (module stop) aborts a running pull', async () => {
    const { run, signal } = await hangingPull();
    h.providers.stop();
    await run;
    expect(signal.aborted).toBe(true);
  });

  it('pullModel is Ollama-only; an unknown job id is rpc.not_found', async () => {
    const openai = f()
      .list({}, LOCAL)
      .find((p) => p.brand === 'openai');
    expect(() => f().pullModel({ connectionId: openai?.id ?? '', slug: 'x' }, LOCAL)).toThrow(
      'provider.not_local',
    );
    await expect(
      f().pullProgress('job_01JF0000000000000000000099', undefined).next(),
    ).rejects.toThrow('rpc.not_found');
  });
});
