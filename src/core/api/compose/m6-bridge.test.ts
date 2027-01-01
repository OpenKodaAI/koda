import { readdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { config, liveFixture, list, call } from '../../../../test/fixtures/m6-bridge';

it('L05 AC 19, 20: discovery may precede a turn but no operation can, and a resumed process gets a fresh grant', async () => {
  const { rt, start, turn, peers, spawn, invoke, active } = await liveFixture();
  const h = await rt.start(start);
  const args = config(peers[0].out);
  const path = args.at(-1) ?? '';
  expect(args.slice(0, 2)).toEqual(['mcp', '--port']);
  expect(args.at(-2)).toBe('--token-file');
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(Object.keys(spawn.mock.calls[0]?.[1].env ?? {})).not.toContain('KODA_BRIDGE_TOKEN');
  expect((await invoke(args, list)).data).toContain('read_file');
  expect((await invoke(args, call('read_file', { path: 'missing' }))).data).toContain(
    '"isError":true',
  );
  await rt.send(h, turn);
  expect((await invoke(args, list)).data).toContain('read_file');
  expect(active).toHaveBeenCalledWith(start, turn, peers[0].proc.pid);
  peers[0].exit();
  await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  await rt.resume(h);
  const next = config(peers[1].out);
  expect(next.at(-1)).not.toBe(path);
  expect((await invoke(args, list)).data).not.toContain('read_file');
  await rt.dispose(h);
  expect(existsSync(next.at(-1) ?? '')).toBe(false);
});
it('L05 §5.6: a removed helper cannot be reused after its first session', async () => {
  const { rt, start, turn, spawn, peers, helper } = await liveFixture();
  expect(helper).not.toHaveBeenCalled();
  const h = await rt.start(start);
  expect(helper).toHaveBeenCalledTimes(1);
  const grant = config(peers[0].out).at(-1);
  if (!grant) throw new Error('Missing bridge grant');
  await rt.send(h, turn);
  peers[0].exit();
  await vi.waitFor(() => expect(existsSync(grant)).toBe(false));
  helper.mockReturnValue(undefined);
  await expect(rt.resume(h)).rejects.toMatchObject({ code: 'runtime.helper_unavailable' });
  expect(helper).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledTimes(1);
});

it('L05 §5.6: refuses an unavailable helper before spawn', async () => {
  const { rt, start, spawn } = await liveFixture('codex', { withoutHelper: true });
  await expect(rt.start(start)).rejects.toMatchObject({ code: 'runtime.helper_unavailable' });
  expect(spawn).not.toHaveBeenCalled();
});

it('L05 §5.6: discovery and dispatch require matching run identity and reject ambiguity before activation', async () => {
  const {
    t,
    k,
    rt,
    start,
    turn,
    peers: [peer],
    invoke,
  } = await liveFixture();
  const h = await rt.start(start);
  const args = config(peer.out);
  const inventory = async () => (await invoke(args, list)).data.includes('read_file');
  expect(await inventory()).toBe(true);
  const other = k.ids.next('run');
  t.db
    .prepare(
      `insert into runs(id,session_id,conversation_id,agent_id,status,trigger,
    initiating_principal,queue_ord,runtime,model_id,provider_connection_id,effort,
    permission_mode,root_run_id,queued_at,updated_at)
    select ?,session_id,conversation_id,agent_id,status,trigger,initiating_principal,
    queue_ord+1,runtime,model_id,provider_connection_id,effort,permission_mode,?,queued_at,updated_at
    from runs where id=?`,
    )
    .run(other, other, turn.runId);
  expect(await inventory()).toBe(false);
  t.db.prepare("update runs set status='cancelled' where id=?").run(other);
  await rt.send(h, turn);
  expect(await inventory()).toBe(true);
  t.db.prepare("update runs set runtime='acp' where id=?").run(turn.runId);
  expect(await inventory()).toBe(false);
  expect((await invoke(args, call('read_file', { path: 'missing' }))).data).toContain(
    '"isError":true',
  );
  expect(
    t.db.prepare('select step_id from tool_calls where run_id=?').get(turn.runId),
  ).toBeUndefined();
});
it('L05 §5.6: helper configuration is removed after an unsuccessful physical spawn', async () => {
  const { rt, start, spawn, deps, k } = await liveFixture();
  spawn.mockRejectedValueOnce(new Error('simulated failure'));
  await expect(rt.start(start)).rejects.toMatchObject({ code: 'runtime.protocol_error' });
  expect(spawn).toHaveBeenCalledOnce();
  expect(deps.lifecycle).not.toHaveBeenCalled();
  expect(
    (await readdir(k.opened.layout.tmp)).filter((name) => name.startsWith('runtime-')),
  ).toEqual([]);
  const h = await rt.start(start);
  await rt.dispose(h);
  expect(spawn).toHaveBeenCalledTimes(2);
});
it('L05 AC 20: the direct HTTP configuration uses a child environment label and no helper arguments', async () => {
  const {
    rt,
    start,
    spawn,
    peers: [p],
  } = await liveFixture('codex', { via: 'env', withoutHelper: true });
  const h = await rt.start(start);
  const [argv, options] = spawn.mock.calls[0]!;
  expect(Object.keys(options.env)).toEqual(['KODA_BRIDGE_TOKEN']);
  expect(argv).toEqual(['codex', 'app-server', '-c', 'mcp_servers={}']);
  const config = JSON.stringify(p.out);
  expect(config).toContain('"bearer_token_env_var":"KODA_BRIDGE_TOKEN"');
  expect(config).not.toContain('test-entry');
  await rt.dispose(h);
});
it('L05 AC 20: incompatible hook and transport cannot downgrade to a direct connection', async () => {
  const { rt, start, launch, spawn } = await liveFixture('claude-cli');
  launch.mediation = 'http-hook';
  await expect(rt.start(start)).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(spawn).not.toHaveBeenCalled();
});

it('L05 §5.13: even a one-shot launch rejects a preconfigured bridge', async () => {
  const { rt, start, launch, spawn } = await liveFixture();
  if (!start.credentialId) throw new Error('Missing fixture credential label');
  launch.helper = { command: 'stale-helper', args: [] };
  launch.releaseChild = vi.fn();
  await expect(
    rt.oneShot({
      credentialId: start.credentialId,
      model: start.model,
      prompt: 'x',
      system: 'title',
      maxOutputTokens: 3,
      signal: start.signal,
    }),
  ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(spawn).not.toHaveBeenCalled();
  expect(launch.releaseChild).toHaveBeenCalledOnce();
});

it('L09 §5.10: without sandbox consent a required and unavailable sandbox denies command execution', async () => {
  const {
    rt,
    start,
    turn,
    t,
    peers: [p],
    m3,
    pending,
  } = await liveFixture();
  const h = await rt.start(start);
  await rt.send(h, turn);
  const params = {
    threadId: 'T',
    turnId: 'turn',
    itemId: 'blocked-1',
    command: 'printf fixture',
    cwd: start.cwd,
  };
  p.emit({ id: 126, method: 'item/commandExecution/requestApproval', params });
  const decision = () =>
    t.db
      .prepare(
        "select decision,reason_codes from guardrail_decisions where run_id=? and tool_name='commandExecution'",
      )
      .get(turn.runId);
  await vi.waitFor(() => expect(decision()).toBeDefined());
  if (m3.procs.sandbox.status() !== 'active' && process.platform !== 'win32') {
    expect(decision()).toEqual({
      decision: 'deny',
      reason_codes: expect.stringContaining('sandbox_unavailable'),
    });
    expect(await pending()).toBeUndefined();
    await vi.waitFor(() =>
      expect(p.out).toContainEqual({ id: 126, result: { decision: 'decline' } }),
    );
  } else {
    expect(decision()).toMatchObject({ decision: 'ask' });
  }
});
