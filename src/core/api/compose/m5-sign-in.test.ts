import { expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { automated, desktop, signInChat } from './m5-sign-in-testing';

async function fixture(scopes?: string[], managed = false, runtime?: string) {
  const provider = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => provider.close());
  return signInChat(provider.url, scopes, managed, runtime);
}

it('L15 AC 43: a model challenge releases its slot, links one inbox decision and signs in only on local authority', async () => {
  const f = await fixture(['write']);
  expect(f.release).toHaveBeenCalledWith(f.runId);
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.inputs()).toEqual([{ type: 'input.requested', principal: 'system' }]);
  expect(f.items()).toMatchObject([
    { title: { key: 'mcp.auth_required' }, href: '/integrations?mcp=' + f.serverId, count: 1 },
  ]);
  await expect(f.auth.startAuth({ serverId: f.serverId }, automated)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(f.state()).toBe('waiting_input');
  expect(await f.finish((await f.start()).flowId)).toBe('completed');
  expect(new URL(f.browser.mock.calls[0]?.[0] ?? '').searchParams.get('scope')).toBe('read write');
  expect(f.db.prepare('SELECT scope FROM mcp_oauth_grants').pluck().get()).toBe('read write');
  expect(f.inputs().at(-1)).toMatchObject({ type: 'input.answered', principal: 'local-desktop' });
  await expect.poll(f.state).toBe('completed');
  // The run itself leaves its own item: nobody was looking (L25 §5.2).
  expect(
    f.items().filter((item: { title: { key: string } }) => item.title.key !== 'inbox.run_finished'),
  ).toEqual([]);
  expect(f.execute).toHaveBeenCalledOnce();
});
it('L15 AC 43: 401 sign-in cancellation expires the wait and closes the inbox', async () => {
  const f = await fixture();
  f.browser.mockImplementationOnce(async () => {});
  const flow = await f.start();
  await f.auth.cancelAuth(flow, desktop);
  await expect.poll(f.state).toBe('completed');
  expect(f.inputs().at(-1)).toMatchObject({ type: 'input.expired' });
  // The run itself leaves its own item: nobody was looking (L25 §5.2).
  expect(
    f.items().filter((item: { title: { key: string } }) => item.title.key !== 'inbox.run_finished'),
  ).toEqual([]);
});
it('L15 AC 43: changed peer cannot receive an in-flight grant', async () => {
  const f = await fixture(['read']);
  const grant = f.db.prepare('select id from mcp_oauth_grants').pluck();
  const before = grant.get();
  const original = f.browser.getMockImplementation();
  f.browser.mockImplementationOnce(async (raw) => {
    f.db.prepare('update mcp_servers set enabled=0,config_hash=?').run('b'.repeat(64));
    await original?.(raw);
  });
  expect(await f.finish((await f.start()).flowId)).not.toBe('completed');
  expect(grant.get()).toBe(before);
  await expect.poll(f.state).toBe('completed');
  expect(f.inputs().at(-1)).toMatchObject({ type: 'input.expired' });
});
it('R5859 the tool of a CLI waits for the sign-in of the person too', async () => {
  const f = await fixture(['write'], false, 'codex');
  expect(f.items()).toMatchObject([{ title: { key: 'mcp.auth_required' } }]);
  expect(await f.finish((await f.start()).flowId)).toBe('completed');
  expect(f.inputs().at(-1)).toMatchObject({ type: 'input.answered', principal: 'local-desktop' });
  await expect.poll(f.state).toBe('completed');
});
it('R5859 a sign-in has its ten minutes, whatever the time limit of the call', async () => {
  const f = await fixture(['read']);
  f.browser.mockImplementationOnce(async () => {});
  const flow = await f.start();
  await expect.poll(() => f.browser.mock.calls.length).toBe(1);
  f.t.clock.advance(9 * 60_000);
  expect(f.state()).toBe('waiting_input');
  f.t.clock.advance(60_000);
  expect(await f.finish(flow.flowId)).toBe('cancelled');
  expect(f.inputs().at(-1)).toMatchObject({ type: 'input.expired' });
});

it.each([true, false])(
  'L15 AC 43: managed sign-in waits for the same account to adopt the grant, changed=%s',
  async (changed) => {
    const f = await fixture(['read'], true);
    expect(f.items()).toMatchObject([
      { href: '/integrations?integration=fixture&account=' + f.accountId },
    ]);
    const { flowId } = await f.start();
    expect(await f.finish(flowId)).toBe('completed');
    expect(f.state()).toBe('waiting_input');
    if (changed)
      f.db
        .prepare("update integration_accounts set external_id='changed' where id=?")
        .run(f.accountId);
    const adopt = f.auth.adopt(flowId, f.accountId, desktop, () => {});
    if (changed) {
      await expect(adopt).rejects.toMatchObject({ code: 'mcp.auth_required' });
      await f.auth.discard(flowId, desktop);
    } else await adopt;
    await expect.poll(f.state).toBe('completed');
    expect(f.inputs().at(-1)).toMatchObject({ type: changed ? 'input.expired' : 'input.answered' });
  },
);
it('L15 AC 43: Stop closes the pending request without a grant or a replay', async () => {
  const f = await fixture(['read']);
  await f.t.client.runs.stop({ runId: f.runId });
  await expect.poll(f.state).toBe('cancelled');
  expect(f.inputs().at(-1)).toMatchObject({ type: 'input.expired' });
  // The run itself leaves its own item: nobody was looking (L25 §5.2).
  expect(
    f.items().filter((item: { title: { key: string } }) => item.title.key !== 'inbox.run_finished'),
  ).toEqual([]);
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledOnce();
});
it('L15 AC 43: recovery expires an orphan exactly once without authorizing the lost call', async () => {
  const f = await fixture(['read']);
  await f.t.client.runs.stop({ runId: f.runId });
  await expect.poll(f.state).toBe('cancelled');
  f.db.prepare("delete from session_events where run_id=? and type='input.expired'").run(f.runId);
  f.db.prepare("update runs set status='waiting_input' where id=?").run(f.runId);
  f.sign.recover();
  f.sign.recover();
  expect(f.inputs().map((row) => (row as { type: string }).type)).toEqual([
    'input.requested',
    'input.expired',
  ]);
  expect(f.state()).toBe('interrupted');
  expect(f.browser).not.toHaveBeenCalled();
});

it('L15 AC 43: an answer while paused never resumes the run by itself', async () => {
  const f = await fixture(['read']);
  await f.t.client.runs.pause({ runId: f.runId });
  expect(f.state()).toBe('paused');
  expect(await f.finish((await f.start()).flowId)).toBe('completed');
  expect(f.state()).toBe('paused');
  expect(f.db.prepare('select resume_to from runs where id=?').pluck().get(f.runId)).toBe('queued');
  await f.t.client.runs.stop({ runId: f.runId });
});
