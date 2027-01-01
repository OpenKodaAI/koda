import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Koda leaves a host, or works there without a Core of its own (L24b §4.5, §5.22, §5.23). */

const open = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const TIME = { timeout: 30_000 };
const SLOW_MS = 600_000;
type H = Awaited<ReturnType<typeof open>>;

/** A run at work on the host. */
async function slow(h: H) {
  await h.load([said('Slowly', { delayMs: SLOW_MS })]);
  const talk = await h.talk();
  const { runId } = await h.send(talk, 'Take your time');
  await h.until(() => h.run(runId)?.status).toBe('running');
  return { talk, runId };
}

const waiting = async (h: H, conversationId: string) =>
  (await h.t.client.messages.list({ conversationId, limit: 20 })).items.flatMap(
    ({ id, blocks, pending }) => (pending ? [{ id, blocks, ...pending }] : []),
  );

describe.skipIf(process.platform === 'win32')('Koda leaves a host', TIME, () => {
  it('L24b AC 108: a copy of Koda gets its own name there, and leaves the other one alone', async () => {
    const h = await open();
    const { talk, runId } = await slow(h);
    const { space } = h.p;
    const before = readFileSync(join(space, 'core-version'), 'utf8');
    await h.t.client.hosts.update({ id: h.p.id, patch: {}, resetNamespace: true });
    expect(h.mirror(talk).sync_state).toBe('detached');
    expect(h.run(runId)).toMatchObject({ status: 'cancelled', error_code: 'host.mirror_invalid' });
    expect(h.hostRun(runId)).toMatchObject({ state: 'ended', pending_control: null });
    expect(h.p.core()).toEqual({ state: 'none', version: null, error: null });
    await h.t.client.hosts.connect({ id: h.p.id });
    await h.p.hosts.reaches(h.p.id, 'online');

    // The other one goes on: its program, its files, its run.
    expect(h.p.starts()).toHaveLength(1);
    expect(readFileSync(join(space, 'core-version'), 'utf8')).toBe(before);
    expect(h.p.host.core.db.conn.prepare('select status from runs').pluck().all()).toEqual([
      'running',
    ]);
    expect(h.p.link().state).toBe('absent');
    // The next work of the copy brings a Core of its own.
    await h.t.client.hosts.reattachMirror({ conversationId: talk });
    await h.send(talk, 'And here?');
    await h.until(() => h.p.link().state).toBe('linked');
    expect(h.p.starts()).toHaveLength(2);
    expect(readdirSync(join(space, '..'))).toHaveLength(2);
    expect(h.p.core()).toMatchObject({ state: 'installed', version: '9.9.9-test' });
  });

  it('L24b §4.5: what a host never took stays as a failed message, and goes once more', async () => {
    const h = await open();
    const talk = await h.talk();
    await h.load([said('First'), said('Then')]);
    await h.ask(talk, 'Hello');
    await h.away();
    const { runId } = await h.send(talk, 'Written on the train');
    expect(await waiting(h, talk)).toMatchObject([{ state: 'waiting', runId }]);
    // The other database there makes the copy useless.
    h.t.core.db.write((tx) =>
      tx.conn.prepare('update host_sync set remote_data_dir_id = ?').run('another'),
    );
    await h.back();
    await h.until(() => h.mirror(talk).sync_state).toBe('detached');
    expect(await waiting(h, talk)).toMatchObject([
      { state: 'failed', runId, code: 'host.mirror_invalid' },
    ]);
    expect(h.run(runId)).toMatchObject({ status: 'cancelled' });
    const again = await h.t.client.runs.retry({ runId });
    await h.until(() => h.run(again.value.runId)?.status).toBe('completed');
    expect(await waiting(h, talk)).toEqual([]);
    expect((await h.said(talk)).slice(-2)).toMatchObject([
      { text: 'Written on the train' },
      { text: 'Then' },
    ]);
  });

  it('L24b §4.3: a host goes back to work without Koda on it', async () => {
    const h = await open();
    const { talk, runId } = await slow(h);
    const agentless = () => h.t.client.hosts.update({ id: h.p.id, patch: { mode: 'agentless' } });
    await expect(agentless()).rejects.toMatchObject({ code: 'host.busy' });
    await h.t.client.runs.stop({ runId });
    await h.until(() => h.run(runId)?.status).toBe('cancelled');
    await h.load([said('Before')]);
    await h.ask(talk, 'One more');
    await h.away();
    const { runId: late } = await h.send(talk, 'Too late');
    await agentless();
    expect(h.mirror(talk).sync_state).toBe('detached');
    expect(await waiting(h, talk)).toMatchObject([{ state: 'failed', runId: late }]);
    h.p.server.link.restore();
    await h.t.client.hosts.connect({ id: h.p.id });
    await h.until(() => h.p.core()).toMatchObject({ state: 'none', version: null });
    expect(h.p.host.core.boot).toBeDefined();
    // Its data stays for the day on which Koda comes back.
    expect(existsSync(join(h.p.space, 'data'))).toBe(true);

    // The conversation goes on with this Core, which has all of it.
    await expect(h.send(talk, 'And now?')).rejects.toMatchObject({
      code: 'run.invalid_transition',
    });
    const { value } = await h.t.client.hosts.reattachMirror({ conversationId: talk });
    expect(h.mirror(talk)).toMatchObject({ id: value.sessionId, sync_state: null });
    expect((await h.said(talk)).map(({ text }) => text)).toContain('One more');
    // Words that wait can still be thrown away.
    const [left] = await waiting(h, talk);
    await h.t.client.messages.delete({ messageId: left?.id ?? '' });
    expect(await waiting(h, talk)).toEqual([]);
  });

  it('L24b AC 25: takes the Core down before its folder goes', async () => {
    const h = await open();
    const talk = await h.talk();
    await h.load([said('Hello')]);
    await h.ask(talk, 'Hello');
    const { value } = await h.t.client.hosts.forget({ id: h.p.id });
    expect(value).toMatchObject({ removed: true, unreachable: false });
    expect(existsSync(h.p.space)).toBe(false);
    expect(h.p.core()).toMatchObject({ state: 'none', version: null });
    expect(h.mirror(talk).sync_state).toBe('detached');
    // Another message brings it back, into an empty folder.
    await h.t.client.hosts.reattachMirror({ conversationId: talk });
    const { runId } = await h.send(talk, 'Back again?');
    await h.until(() => h.p.link().state).toBe('linked');
    await h.until(() => h.run(runId)?.status).toMatch(/completed|failed/);
    expect(h.p.starts()).toHaveLength(2);
  });
});
