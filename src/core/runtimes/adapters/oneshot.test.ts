import { expect, it, vi } from 'vitest';
import { fixture } from './fixture';
import { createExternalRuntimes } from './index';

it('L05 AC 33, 44 — forbids tools, requests read-only and degrades only the timed out turn', async () => {
  const {
    deps,
    clock,
    start,
    spawn,
    peers: [p, q],
  } = fixture();
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  const input = {
    credentialId: 'credential',
    model: start.model,
    system: 'title',
    prompt: 'hi',
    maxOutputTokens: 10,
    signal: start.signal,
  };
  for (const peer of [p, q])
    peer.input.mockImplementation(({ id, method }) => {
      if (!method) return;
      const send = (result: unknown) => peer.emit({ id, result });
      if (method === 'initialize') send({});
      if (method === 'thread/start')
        send({ approvalPolicy: 'untrusted', sandbox: { type: 'readOnly' }, thread: { id: 'T' } });
      if (method === 'turn/start') send({ turn: { id: 'turn' } });
    });
  const pending = rt.oneShot(input);
  await vi.waitFor(() =>
    expect(p.out).toContainEqual(expect.objectContaining({ method: 'turn/start' })),
  );
  expect(p.out).toContainEqual(
    expect.objectContaining({
      method: 'thread/start',
      params: expect.objectContaining({ sandbox: 'read-only', approvalPolicy: 'untrusted' }),
    }),
  );
  const params = { threadId: 'T', turnId: 'turn', itemId: 'c' };
  p.emit({ id: 101, method: 'item/commandExecution/requestApproval', params });
  p.emit({ id: 102, method: 'item/fileChange/requestApproval', params });
  await vi.waitFor(() =>
    expect(p.out).toContainEqual({ id: 102, result: { decision: 'decline' } }),
  );
  expect(p.out).toContainEqual({ id: 101, result: { decision: 'decline' } });
  expect(deps.permission).not.toHaveBeenCalled();
  clock.advance(60000);
  await expect(pending).rejects.toMatchObject({ code: 'runtime.start_timeout' });
  expect(p.proc.kill).toHaveBeenCalled();
  const next = rt.oneShot(input);
  await vi.waitFor(() =>
    expect(q.out).toContainEqual(expect.objectContaining({ method: 'turn/start' })),
  );
  q.emit({ method: 'item/agentMessage/delta', params: { ...params, delta: 'ok' } });
  q.emit({
    method: 'turn/completed',
    params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
  });
  expect(await next).toEqual({ text: 'ok', usage: null });
  expect(spawn.mock.calls[0]?.[1].cwd).not.toBe(spawn.mock.calls[1]?.[1].cwd);
  expect(q.proc.kill).toHaveBeenCalled();
  await registry.close();
});
