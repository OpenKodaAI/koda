import { expect, it, vi } from 'vitest';
import * as z from 'zod';
import { call, config, list, liveFixture } from '../../../../test/fixtures/m6-bridge';

const inspect = 'mcp__widget__inspect';
const Answer = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ text: z.string() })).length(1),
  }),
});
const said = (data: string) => {
  const { isError = false, content } = Answer.parse(JSON.parse(data)).result;
  return { isError, text: content[0]?.text ?? '' };
};

async function codex(peer = false) {
  const f = await liveFixture('codex', { execute: true });
  if (peer) await f.mcpPeer();
  const h = await f.rt.start(f.start);
  const args = config(f.peers[0].out);
  await f.rt.send(h, f.turn);
  return { ...f, args };
}

it('L05 AC 47 (R5854): a tool that fails tells the CLI what went wrong', async () => {
  const { invoke, args, t, turn } = await codex();
  const { data, code } = await invoke(args, call('read_file', { path: 'missing.txt' }));
  expect(code).toBe(0);
  const answer = said(data);
  expect(answer.isError).toBe(true);
  expect(answer.text).toMatch(/^Error fs\.not_found/);
  const row = t.db.prepare('select status,error_code from tool_calls where run_id=?');
  expect(row.all(turn.runId)).toEqual([{ status: 'failed', error_code: 'fs.not_found' }]);
});

it('R5854 a refusal of the person reads as one, and not as a broken bridge', async () => {
  const { invoke, args, answer } = await codex(true);
  const action = invoke(args, call(inspect));
  await answer('deny');
  expect(said((await action).data)).toEqual({
    isError: true,
    text: expect.stringContaining('user_denied'),
  });
});

it('R5854 a tool that Koda does not offer is named as such', async () => {
  const { invoke, args } = await codex();
  expect(said((await invoke(args, call('no_such_tool'))).data)).toEqual({
    isError: true,
    text: 'Error tool.not_found',
  });
});

it('R5851 a request that the bridge does not know ends alone, and a notice needs no answer', async () => {
  const { invoke, args } = await codex();
  const rpc = { jsonrpc: '2.0' };
  const unknown = await invoke(args, { ...rpc, id: 7, method: 'resources/list', params: {} });
  expect(unknown.code).toBe(0);
  expect(JSON.parse(unknown.data)).toMatchObject({ id: 7, error: { code: -32601 } });
  for (const method of ['notifications/cancelled', 'notifications/roots/list_changed'])
    expect(await invoke(args, { ...rpc, method, params: { requestId: 2 } })).toEqual({
      code: 0,
      data: '',
    });
  expect((await invoke(args, list)).data).toContain('read_file');
});

it('R5858 a CLI sees every tool of the turn, and no search for tools that it could not call', async () => {
  const { invoke, args, answer, t } = await codex(true);
  await t.client.settings.set({ key: 'tools.deferThresholdTokens', value: 1 });
  const { data } = await invoke(args, list);
  expect(data).toContain(inspect);
  expect(data).not.toContain('tool_search');
  const action = invoke(args, call(inspect));
  await answer();
  expect(said((await action).data)).toMatchObject({ isError: false });
});

it('R5856 a command that asks again under the same id is asked again, and both end with it', async () => {
  const { peers, start, turn, t, answer } = await codex();
  const [p] = peers;
  const params = {
    threadId: 'T',
    turnId: 'turn',
    itemId: 'command-1',
    command: 'printf local',
    cwd: start.cwd,
  };
  for (const id of [60, 61]) {
    p.emit({ id, method: 'item/commandExecution/requestApproval', params });
    await answer();
    await vi.waitFor(() => expect(p.out).toContainEqual({ id, result: { decision: 'accept' } }));
  }
  const rows = () =>
    t.db.prepare('select status from tool_calls where run_id=?').pluck().all(turn.runId);
  expect(rows()).toEqual(['running', 'running']);
  p.emit({
    method: 'item/completed',
    params: { ...params, item: { type: 'commandExecution', id: 'command-1', status: 'completed' } },
  });
  await vi.waitFor(() => expect(rows()).toEqual(['done', 'done']));
});
