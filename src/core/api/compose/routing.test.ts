import { afterAll, onTestFinished, beforeAll, describe, expect, it, vi } from 'vitest';
import { setImmediate as tick } from 'node:timers/promises';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { openChatTest } from '../testing';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

const open = (turns: object[]) => openChatTest(server.url, turns, onTestFinished);

const response = { stream: [{ text: 'complete' }], usage: { input: 20, output: 3 } };
const limit = (retryAfterS: number) => ({ error: { kind: 'rate_limit', retryAfterS } });
const timeout = { error: { kind: 'timeout' } };

describe('native chat retries on a composed Core', () => {
  it('L04 §7, L07 §6: an overflow with compaction off fails once without leaking the vendor error', async () => {
    const h = await open([{ error: { kind: 'context_length' } }, response]);
    expect(
      h.db
        .prepare("UPDATE conversations SET auto_compact='off' WHERE lead_agent_id=?")
        .run(h.agent.id).changes,
    ).toBe(1);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const run = await h.send();
      await expect
        .poll(() => h.row(run))
        .toMatchObject({ status: 'failed', error_code: 'context.window_exceeded' });
      expect(stderr).not.toHaveBeenCalled();
      expect(h.ledger(run)).toMatchObject([
        { status: 'error', error_code: 'provider.context_overflow' },
      ]);
    } finally {
      stderr.mockRestore();
    }
  });

  it.each([false, true])(
    'L07 §6: an overflow rebuilds once with automatic compaction (second overflow %s)',
    async (again) => {
      const overflow = { error: { kind: 'context_length' } };
      const h = await open([overflow, again ? overflow : response, response]);
      const run = await h.send();
      await expect
        .poll(() => h.row(run))
        .toMatchObject(
          again
            ? { status: 'failed', error_code: 'context.window_exceeded' }
            : { status: 'completed' },
        );
      expect(h.ledger(run)).toMatchObject([
        { status: 'error', error_code: 'provider.context_overflow' },
        again ? { status: 'error', error_code: 'provider.context_overflow' } : { status: 'ok' },
      ]);
    },
  );

  it('L04 AC 10: the server delay replaces the first jitter interval', async () => {
    const h = await open([limit(2), response]);
    const run = await h.send();
    await expect.poll(() => h.ledger(run).length).toBe(1);
    h.clock.advance(1_999);
    await tick();
    expect(h.ledger(run)).toHaveLength(1);
    h.clock.advance(1);
    await expect.poll(() => h.row(run)).toMatchObject({ status: 'completed' });
    expect(h.ledger(run)).toMatchObject([{ status: 'error' }, { status: 'ok' }]);
    const ids = (sql: string) => h.db.prepare(sql).pluck().all(run);
    const events = ids(
      "select json_extract(payload, '$.usageEventId') from session_events where run_id = ? and type = 'usage.recorded' order by seq",
    );
    expect(events).toEqual(
      ids("select id from usage_events where run_id = ? and purpose = 'chat' order by rowid"),
    );
  });

  it('L04 AC 10: a 120 second reset parks a run with no fallback immediately', async () => {
    const h = await open([limit(120), response]);
    const run = await h.send();
    await expect.poll(() => h.ledger(run).length).toBe(1);
    await tick();
    expect(h.row(run)).toMatchObject({
      status: 'held',
      hold_reason: 'usage-limit',
      hold_until: h.clock.now() + 120_000,
    });
    expect(h.ledger(run)).toHaveLength(1);
  });

  it('L04 AC 27: disabling retries fails a timeout with its original code', async () => {
    const h = await open([timeout, response]);
    await h.client.settings.set({ key: 'providers.maxRetries', value: 0 });
    const run = await h.send();
    await expect.poll(() => h.ledger(run).length).toBe(1);
    await tick();
    expect(h.row(run)).toMatchObject({ status: 'failed', error_code: 'provider.timeout' });
    expect(h.ledger(run)).toHaveLength(1);
  });
});

const billing = { error: { kind: 'billing' } };

describe('native credential selection and recovery', () => {
  it('L04 AC 14: a pin selects the ledger credential independently of the default', async () => {
    const h = await open([response]);
    const other = await h.second();
    await h.client.agents.update({
      id: h.agent.id,
      rev: h.agent.rev,
      patch: { credentialId: other.id },
    });
    const run = await h.send();
    await expect.poll(() => h.row(run)).toMatchObject({ status: 'completed' });
    expect(h.ledger(run)).toMatchObject([{ credential_id: other.id }]);
  });

  it('L04 AC 27: auth holds the run and marks its credential until that credential tests OK', async () => {
    const h = await open([{ error: { kind: 'auth' } }, response]);
    const run = await h.send();
    await expect.poll(() => h.ledger(run).length).toBe(1);
    await tick();
    expect(h.row(run)).toMatchObject({ status: 'held', hold_reason: 'credentials' });
    const cred = h.db
      .prepare('select status, last_error from provider_credentials where id = ?')
      .get(h.credential.id);
    expect(cred).toEqual({ status: 'error', last_error: 'provider.auth_failed' });
    h.clock.advance(60_000);
    await tick();
    expect(h.ledger(run)).toHaveLength(1);
    expect((await h.client.providers.test({ credentialId: h.credential.id })).value.ok).toBe(true);
    h.clock.advance(5_000);
    await expect.poll(() => h.row(run)).toMatchObject({ status: 'completed' });
  });

  it('L04 AC 27: a credential tested before the first scheduler probe resumes its own chat', async () => {
    const h = await open([{ error: { kind: 'auth' } }, response]);
    const other = await h.second();
    const run = await h.send();
    await expect
      .poll(() => h.row(run))
      .toMatchObject({ status: 'held', hold_reason: 'credentials' });
    await h.client.providers.test({ credentialId: other.id });
    expect(h.row(run)).toMatchObject({ status: 'held' });
    expect((await h.client.providers.test({ credentialId: h.credential.id })).value.ok).toBe(true);
    h.clock.advance(0);
    await expect.poll(() => h.row(run)).toMatchObject({ status: 'completed' });
    expect(h.ledger(run)).toMatchObject([{ status: 'error' }, { status: 'ok' }]);
  });

  it('L04 AC 39, L06 AC 69: an unknown reset waits for Retry or a successful test of the billed credential only', async () => {
    const h = await open([billing, response, billing, response]);
    const other = await h.second();
    const first = await h.send();
    await expect
      .poll(() => h.row(first))
      .toMatchObject({ status: 'held', hold_reason: 'usage-limit', hold_until: null });
    await h.client.runs.resume({ runId: first });
    h.clock.advance(0);
    await expect.poll(() => h.row(first)).toMatchObject({ status: 'completed' });
    const next = await h.send();
    await expect
      .poll(() => h.row(next))
      .toMatchObject({ status: 'held', hold_reason: 'usage-limit', hold_until: null });
    await h.client.providers.test({ credentialId: other.id });
    h.clock.advance(60_000);
    expect(h.row(next)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
    await h.client.providers.test({ credentialId: h.credential.id });
    expect(h.row(next)).toMatchObject({ status: 'queued' });
    h.clock.advance(0);
    await expect.poll(() => h.row(next)).toMatchObject({ status: 'completed' });
  });

  it('L10 AC 21: disconnection and unavailable models remain unsendable', async () => {
    const h = await open([response]);
    h.write((tx) =>
      tx.conn
        .prepare('update provider_connections set enabled = 0 where id = ?')
        .run(h.primary.providerId),
    );
    await expect(h.send()).rejects.toMatchObject({ code: 'agent.no_model' });
    h.write((tx) => {
      tx.conn
        .prepare('update provider_connections set enabled = 1 where id = ?')
        .run(h.primary.providerId);
      tx.conn.prepare('update models set available = 0 where id = ?').run(h.primary.modelId);
    });
    await expect(h.send()).rejects.toMatchObject({ code: 'agent.no_model' });
  });

  it('L04 AC 40: removing the default holds an unpinned chat until the user explicitly selects a replacement', async () => {
    const h = await open([response]);
    const other = await h.second();
    await h.client.providers.removeCredential({ id: h.credential.id });
    const run = await h.send();
    h.clock.advance(5_000);
    await tick();
    expect(h.row(run)).toMatchObject({ status: 'held', hold_reason: 'credentials' });
    expect(h.ledger(run)).toHaveLength(0);
    await h.client.providers.setDefaultCredential({
      connectionId: h.primary.providerId,
      credentialId: other.id,
    });
    h.clock.advance(5_000);
    await expect.poll(() => h.row(run)).toMatchObject({ status: 'completed' });
    expect(h.ledger(run)).toMatchObject([{ credential_id: other.id }]);
  });
});
