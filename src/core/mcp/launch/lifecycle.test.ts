import { writeFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { KodaError } from '../../kernel';
it('L15 AC 2, L15 AC 3 supervises a single preview, unchanged argv, minimal env and idle shutdown', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  expect(h.peers).toHaveLength(0);
  await expect(h.m.acquire(id, 'use')).rejects.toMatchObject({ code: 'mcp.not_running' });
  const [a, b] = await Promise.all([h.m.acquire(id, 'preview'), h.m.acquire(id, 'preview')]);
  expect(a.peer).toBe(b.peer);
  expect(h.peers).toHaveLength(1);
  const e = h.peers[0];
  if (e?.transport !== 'stdio') throw new Error('missing supervised peer');
  const output = await new Promise<string>((resolve) =>
    e.child.stdout?.once('data', (data) => resolve(String(data))),
  );
  const actual = JSON.parse(output);
  expect(actual.argv).toEqual(['a&b', '%PATH%', '']);
  expect(actual.keys).not.toContain('AWS_SECRET_ACCESS_KEY');
  expect(actual.keys).not.toContain('NODE_OPTIONS');
  expect(actual.keys).toEqual(expect.arrayContaining(['PATH', 'TEMP', 'TMP', 'TMPDIR']));
  expect(h.db.conn.prepare("SELECT COUNT(*) FROM processes WHERE owner='mcp'").pluck().get()).toBe(
    1,
  );
  a.release();
  h.clock.advance(60000);
  expect((await h.m.getServer({ id }, desktop)).status).toBe('running');
  b.release();
  h.clock.advance(60000);
  await e.child.exited;
  expect(h.onInvalidate).toHaveBeenCalledWith(id);
});
it('L15 AC 4 and L15 AC 24 deny changed launch text and drift on disk', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  await writeFile(h.script, 'process.exit(1)');
  await expect(h.m.start({ id }, desktop)).rejects.toMatchObject({ code: 'mcp.consent_required' });
  expect((await h.m.getServer({ id }, desktop)).attention).toBe('consent');
  const { value } = await h.m.updateServer({ id, patch: { args: [h.script, 'changed'] } }, desktop);
  expect(value.enabled).toBe(false);
  await expect(h.m.start({ id }, desktop)).rejects.toMatchObject({ code: 'mcp.consent_required' });
  expect(h.peers).toHaveLength(0);
});
it('L15 AC 6 reaps five crashed children with bounded backoff and halts automatic restarts', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  await h.m.start({ id }, desktop);
  for (let i = 0; i < 5; i++) {
    await vi.waitFor(() => expect(h.peers.length).toBe(i + 1), { timeout: 5000 });
    const e = h.peers[i];
    if (e?.transport !== 'stdio') throw new Error('missing child');
    e.child.kill('SIGKILL');
    await e.child.exited;
    await vi.waitFor(
      async () => expect((await h.m.getServer({ id }, desktop)).status).toBe('error'),
      { timeout: 5000 },
    );
    expect(h.onInvalidate).toHaveBeenCalledTimes(i + 1);
    const delay = 1000 * 2 ** i;
    h.clock.advance(delay - 1);
    expect(h.peers.length).toBe(i + 1);
    h.clock.advance(1);
  }
  h.clock.advance(600000);
  expect(h.peers.length).toBe(5);
  expect((await h.m.getServer({ id }, desktop)).status).toBe('error');
  expect(
    h.db.conn.prepare("SELECT count(*) FROM events WHERE name='mcp.server_failed'").pluck().get(),
  ).toBe(1);
});
it('L15 AC 31 refuses unavailable confinement without spawning', async ({ onTestFinished }) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  await expect(h.m.createServer({ ...h.draft, sandbox: true }, desktop)).rejects.toMatchObject({
    code: 'mcp.sandbox_unavailable',
    messageRef: { params: { reason: 'userns_restricted' } },
  });
  expect(h.peers).toHaveLength(0);
});
it('L15 AC 1 unconfirmed draft is silent, confirmed draft stops without durable consent', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const draft = h.draft;
  const { value } = await h.m.testDraft({ draft }, desktop);
  expect(h.peers.length).toBe(0);
  if (!('needsConsent' in value)) throw new Error('expected review');
  const result = await h.m.testDraft({ draft, confirmedHash: value.configHash }, desktop);
  expect(result.value).toMatchObject({ ok: true, tools: [{ name: 'echo' }] });
  expect(h.peers.length).toBe(1);
  expect((await h.m.listServers({}, desktop)).items).toEqual([]);
});

it('L15 §3: a failed test of a draft carries the last lines of the server, without its secrets', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  await writeFile(
    h.script,
    `process.stderr.write('line\\n'.repeat(30) + "\\nError: Cannot find module 'zod'\\n" + 'x'.repeat(900));`,
  );
  h.connect.mockImplementationOnce(async (_policy, endpoint) => {
    if (endpoint.transport === 'stdio') await endpoint.child.exited;
    throw new KodaError('mcp.spawn_failed');
  });
  const { value } = await h.m.testDraft({ draft: h.draft }, desktop);
  if (!('needsConsent' in value)) throw new Error('expected review');
  const result = await h.m.testDraft({ draft: h.draft, confirmedHash: value.configHash }, desktop);
  if (!('logTail' in result.value)) throw new Error('expected a failure');
  const { logTail, error } = result.value;
  expect(error.code).toBe('mcp.spawn_failed');
  expect(logTail).toHaveLength(20);
  expect(logTail.slice(-2)).toEqual(["Error: Cannot find module 'zod'", 'x'.repeat(500)]);
});

it('L15 AC 6 stops an initializing draft and awaits supervised exit before stopAll returns', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const { value } = await h.m.testDraft({ draft: h.draft }, desktop);
  if (!('needsConsent' in value)) throw new Error('expected consent');
  let release = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  let aborted = false;
  h.listDraftTools.mockImplementationOnce(async (_peer, signal) => {
    signal.addEventListener(
      'abort',
      () => {
        aborted = true;
        release();
      },
      { once: true },
    );
    await gate;
    return [];
  });
  const active = h.m.testDraft({ draft: h.draft, confirmedHash: value.configHash }, desktop);
  await vi.waitFor(() => expect(h.listDraftTools).toHaveBeenCalled(), { timeout: 5000 });
  try {
    await h.m.stopAll();
    expect(aborted).toBe(true);
  } finally {
    release();
    await active;
  }
});
