import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createLogs } from './logs';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';

it('L15 AC 37 rotates redacted logs and streams a bounded tail', async ({ onTestFinished }) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const logs = createLogs(h, 'fixture');
  h.redactor.prime('test', ['fixture-secret-123']);
  for (let i = 0; i < 430; i++) logs.append('fixture-secret-123' + 'x'.repeat(8100));
  logs.close();
  const files = readdirSync(h.logs);
  expect(files).toHaveLength(3);
  for (const file of files) {
    const path = join(h.logs, file);
    expect(statSync(path).size).toBeLessThanOrEqual(1024 * 1024);
    expect(readFileSync(path, 'utf8')).not.toContain('fixture-secret-123');
  }
  const stream = logs.read(429);
  expect((await stream.next()).value).toMatchObject({ type: 'items', cursor: 430 });
  expect((await stream.next()).value).toMatchObject({ type: 'end' });
});
it('L15 AC 37 confines the private endpoint and OAuth headers to the dialer and revokes before removal', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const url = 'https://example.test/service?key=CANARY';
  const { value: s } = await h.m.createServer(
    { name: 'remote', transport: 'http', scope: { kind: 'workspace' }, authKind: 'oauth', url },
    desktop,
  );
  expect(JSON.stringify(s)).not.toContain('CANARY');
  const id = s.id;
  await h.m.consent({ id, configHash: s.configHash }, desktop);
  expect((await h.m.getServer({ id }, desktop)).attention).toBe('auth');
  const hash = await h.m.confirmOAuthOrigin(id, s.configHash, 'https://auth.example.test');
  expect(hash).not.toEqual(s.configHash);
  expect(await h.m.oauthServer(id)).toEqual({
    resource: url,
    configHash: hash,
    allowedOrigins: ['https://auth.example.test'],
  });
  h.authorization.headers.mockResolvedValue(new Headers({ Authorization: 'Bearer fixture-only' }));
  const lease = await h.m.acquire(id, 'preview');
  lease.release();
  expect(h.peers[0]).toMatchObject({ transport: 'http', oauth: true, url });
  expect(h.authorization.headers).toHaveBeenCalledOnce();
  await h.m.removeServer({ id }, desktop);
  expect(h.authorization.revoke).toHaveBeenCalledWith({ serverId: id });
  expect(h.db.conn.prepare('SELECT count(*) FROM secrets WHERE owner_id=?').pluck().get(id)).toBe(
    0,
  );
});
it('L15 AC 33 never falls back to local launch for an unsupported host', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  await expect(
    h.m.createServer({ ...h.draft, hostId: h.ids.next('hst') }, desktop),
  ).rejects.toMatchObject({ code: 'mcp.host_kind_unsupported' });
  expect(h.peers).toHaveLength(0);
});
it('L15 AC 4 invalidates previews when only the private value changes', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const { value: s } = await h.m.createServer(
    {
      name: 'remote',
      transport: 'http',
      scope: { kind: 'workspace' },
      url: 'https://example.test/mcp?key=CANARY',
    },
    desktop,
  );
  await h.m.consent({ id: s.id, configHash: s.configHash }, desktop);
  const lease = await h.m.acquire(s.id, 'preview');
  const close = vi.spyOn(lease.peer, 'close');
  const { value: updated } = await h.m.updateServer(
    { id: s.id, patch: { url: 'https://example.test/mcp?key=CANARY2' } },
    desktop,
  );
  expect(updated.configHash).toBe(s.configHash);
  expect(updated.attention).toBeUndefined();
  expect(h.onInvalidate).toHaveBeenCalledWith(s.id);
  expect(close).toHaveBeenCalledOnce();
  lease.release();
});

it('L15 AC 4 rejects acquisition while revocation is pending', async ({ onTestFinished }) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  h.authorization.revoke.mockImplementation(() => promise);
  const removal = h.m.removeServer({ id }, desktop);
  await vi.waitFor(() => expect(h.authorization.revoke).toHaveBeenCalled());
  try {
    await expect(h.m.acquire(id, 'use')).rejects.toMatchObject({ code: 'mcp.not_running' });
  } finally {
    resolve();
    await removal;
  }
  expect(h.peers.length).toBe(0);
});

it('L15 AC 33 and L15 AC 37 withhold private arguments from remote review until consent', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const { createMcpLauncher } = await import('./index');
  const host = {
    review: vi.fn().mockResolvedValue({
      launch: h.draft.launch,
      pins: { files: [], integrity: 'a'.repeat(64) },
    }),
    install: vi.fn(),
    start: vi.fn().mockRejectedValue(new Error('fixture host offline')),
  };
  const m = createMcpLauncher({ ...h, host });
  try {
    const { value } = await m.createServer(
      { ...h.draft, hostId: h.ids.next('hst'), args: ['--token', 'REMOTE-CANARY'] },
      desktop,
    );
    expect(JSON.stringify(host.review.mock.calls)).not.toContain('REMOTE-CANARY');
    expect(host.start).not.toHaveBeenCalled();
    await m.consent({ id: value.id, configHash: value.configHash }, desktop);
    await expect(m.acquire(value.id, 'preview')).rejects.toMatchObject({
      code: 'mcp.spawn_failed',
    });
    expect(host.start.mock.calls[0]?.[1]).toMatchObject({ args: ['--token', 'REMOTE-CANARY'] });
    expect(h.peers).toHaveLength(0);
  } finally {
    await m.close();
  }
});

it('L15 §5.2: approved authorization origins remain visible on the next consent review', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const issuer = 'https://auth.example.test';
  const {
    value: { id, configHash },
  } = await h.m.createServer(
    {
      name: 'remote',
      transport: 'http',
      scope: { kind: 'workspace' },
      authKind: 'oauth',
      url: 'https://api.example.test/mcp',
    },
    desktop,
  );
  await h.m.consent({ id, configHash }, desktop);
  await h.m.confirmOAuthOrigin(id, configHash, issuer);
  const details = await h.m.getServer({ id }, desktop);

  expect(details.consentSummary).toMatchObject({ authOrigins: [issuer] });
});
