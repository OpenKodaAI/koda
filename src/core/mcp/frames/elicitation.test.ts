import { Client, type ElicitRequestParams } from '@modelcontextprotocol/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { createElicitations, type ElicitationDeps } from './elicitation';

function fixture() {
  const t = migratedTestDb();
  const run = seedToolRun(t);
  const serverId = t.ids.next('mcp');
  t.db.conn
    .prepare(
      `insert into mcp_servers(id,name,transport,url,auth_kind,config_hash,created_at,updated_at)
    values (?,'first','http','https://a.test','oauth',printf('%064x',0),0,0)`,
    )
    .run(serverId);
  const policy = {
    serverId,
    name: 'first',
    scope: { kind: 'workspace' as const },
    configHash: '0'.repeat(64),
    callTimeoutMs: 5000,
    concurrency: 1,
  };
  const wait = vi.fn<ElicitationDeps['wait']>(async () => {});
  const open = vi.fn(async () => {});
  const check = vi.fn();
  const fail = vi.fn();
  const client = new Client({ name: 'test', version: '1' });
  const abort = new AbortController();
  const deps = { ...t, wait, open, check };
  const service = createElicitations(deps);
  const caller = { principal: 'local-desktop' as const, clientId: 'desktop' };
  const ask = (params: ElicitRequestParams, live = true) =>
    service.elicit(policy, client, params, abort.signal, live ? { ...run, fail } : undefined);
  const rows = () => t.db.conn.prepare('select * from mcp_elicitations').all();
  const answer = (values?: Record<string, string>) =>
    service.respondElicitation(
      {
        id: wait.mock.calls[0]?.[0].id as `eli_${string}`,
        action: 'accept',
        ...(values ? { values } : {}),
      },
      caller,
    );
  onTestFinished(() => {
    service.close();
    t.close();
  });
  return { ask, rows, wait, open, answer, fail, abort, check, service, policy, ...t };
}
const form = {
  mode: 'form',
  message: 'untrusted prompt',
  requestedSchema: {
    type: 'object',
    properties: {
      'shipping address': { type: 'string' },
      'passenger name': { type: 'string' },
    },
    required: ['shipping address'],
  },
} satisfies ElicitRequestParams;

it.each(['password', 'API_Key', 'Enter your OTP', 'private-key', 'pin', 'secret'])(
  'L15 AC 16: refuses sensitive title %s without displaying a block',
  async (title) => {
    const t = fixture();
    expect(
      await t.ask({
        ...form,
        requestedSchema: { type: 'object', properties: { name: { type: 'string', title } } },
      }),
    ).toEqual({ action: 'decline' });
    expect(t.fail).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'mcp.elicitation_sensitive' }),
    );
    expect(t.wait).not.toHaveBeenCalled();
  },
);
it('L15 AC 16: refuses a sensitive name or password format', async () => {
  const t = fixture();
  for (const properties of [
    { password: { type: 'string' } },
    { name: { type: 'string', format: 'password' } },
  ]) {
    const params: unknown = { ...form, requestedSchema: { type: 'object', properties } };
    expect(await t.ask(params as ElicitRequestParams)).toEqual({ action: 'decline' });
  }
  expect(t.wait).not.toHaveBeenCalled();
});
it('L15 AC 16: issues one R5 wait and sends only a valid answer once, without retaining values', async () => {
  const t = fixture();
  const pending = t.ask(form);
  expect(t.wait).toHaveBeenCalledWith(
    expect.objectContaining({
      block: expect.objectContaining({
        type: 'form',
        fields: expect.arrayContaining([expect.objectContaining({ id: 'passenger name' })]),
      }),
    }),
  );
  expect(await t.ask(form)).toEqual({ action: 'cancel' });
  await expect(t.answer({ extra: 'x' })).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  const values = { 'shipping address': 'private answer' };
  await t.answer(values);
  expect(await pending).toEqual({ action: 'accept', content: values });
  expect(t.rows()[0]).toMatchObject({ state: 'accepted', schema_json: '{}' });
  expect(JSON.stringify(t.rows())).not.toMatch(/private answer|untrusted prompt/);
  await expect(t.answer(values)).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
});
it('L15 AC 40: no run cancels immediately and only persisted servers have audit metadata', async () => {
  const t = fixture();
  expect(await t.ask(form, false)).toEqual({ action: 'cancel' });
  expect(t.rows()).toEqual([
    expect.objectContaining({ state: 'expired', session_id: null, run_id: null }),
  ]);
  t.policy.serverId = t.ids.next('mcp');
  expect(await t.ask(form, false)).toEqual({ action: 'cancel' });
  expect(t.rows()).toHaveLength(1);
  expect(t.wait).not.toHaveBeenCalled();
});
it.each(['timeout', 'stop', 'abort'])('L15 AC 16: %s expires the wait', async (kind) => {
  const t = fixture();
  const pending = t.ask(form);
  if (kind === 'timeout') t.clock.advance(600000);
  if (kind === 'stop') t.service.invalidate(t.policy.serverId);
  if (kind === 'abort') t.abort.abort();
  expect(await pending).toEqual({ action: 'cancel' });
  expect(t.fail).toHaveBeenCalledWith(expect.objectContaining({ code: 'mcp.elicitation_expired' }));
  expect(t.rows()[0]).toMatchObject({ state: 'expired' });
  expect(t.wait.mock.calls[0]?.[0].signal.aborted).toBe(true);
});
it('L15 AC 38: refuses file URLs and only opens a safe URL on explicit acceptance', async () => {
  const t = fixture();
  const params = {
    mode: 'url',
    message: 'prompt',
    elicitationId: 'id',
    url: 'file:///file',
  } satisfies ElicitRequestParams;
  expect(await t.ask(params)).toEqual({ action: 'decline' });
  expect(t.wait).not.toHaveBeenCalled();
  const url = 'https://login.test/start?op=private';
  const pending = t.ask({ ...params, url });
  expect(t.open).not.toHaveBeenCalled();
  expect(t.wait.mock.calls[0]?.[0].block).toMatchObject({
    type: 'decision',
    description: 'https://login.test',
  });
  await t.answer();
  expect(await pending).toEqual({ action: 'accept' });
  expect(t.open).toHaveBeenCalledWith(url);
  expect(JSON.stringify(t.rows())).not.toContain('private');
});

it('L15 AC 16: a rejected client cannot consume the run and a valid decline releases it', async () => {
  const t = fixture();
  const pending = t.ask(form);
  t.check.mockImplementationOnce(() => {
    throw new Error('denied');
  });
  await expect(t.answer({ 'shipping address': 'private' })).rejects.toThrow();
  expect(t.rows()[0]).toMatchObject({ state: 'pending' });
  const id = t.wait.mock.calls[0]?.[0].id as `eli_${string}`;
  await t.service.respondElicitation(
    { id, action: 'decline' },
    { principal: 'local-desktop', clientId: 'viewer' },
  );
  expect(await pending).toEqual({ action: 'decline' });
  expect(t.rows()[0]).toMatchObject({ state: 'declined' });
});
it('L15 AC 16: recovers an abandoned wait without retaining a pending question', async () => {
  const t = fixture();
  const pending = t.ask(form);
  const restored = createElicitations({ ...t, wait: t.wait, check: t.check, open: t.open });
  expect(t.rows()[0]).toMatchObject({ state: 'expired' });
  t.service.close();
  expect(await pending).toEqual({ action: 'cancel' });
  restored.close();
});

it('L15 AC 40: stale run context cancels without keeping a session reference', async () => {
  const t = fixture();
  t.db.conn.prepare("update runs set status='cancelled'").run();
  expect(await t.ask(form)).toEqual({ action: 'cancel' });
  expect(t.rows()).toEqual([
    expect.objectContaining({ state: 'expired', session_id: null, run_id: null }),
  ]);
  expect(t.wait).not.toHaveBeenCalled();
});

it('L15 AC 16: a superseded wait expires before its release notification', async () => {
  const t = fixture();
  const pending = t.ask(form);
  const wait = t.wait.mock.calls[0]?.[0];
  if (!wait) throw new Error('Wait not published');
  let rows: unknown;
  wait.signal.addEventListener('abort', () => {
    rows = t.rows();
  });
  wait.cancel();
  expect(await pending).toEqual({ action: 'cancel' });
  expect(rows).toMatchObject([{ state: 'expired' }]);
});
