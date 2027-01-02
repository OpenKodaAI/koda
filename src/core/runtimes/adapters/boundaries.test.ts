import { expect, it, vi } from 'vitest';
import { fixture, all } from './fixture';
import { createExternalRuntimes } from './index';

it('L05 AC 9, 16, 26 — reauthorizes a live handle and refuses a weaker response on resume', async () => {
  const {
    deps,
    start,
    turn,
    peers: [p, q],
  } = fixture();
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  const h = await rt.start(start);
  p.exit();
  await vi.waitFor(() => expect(deps.lifecycle).toHaveBeenCalledTimes(2));
  q.input.mockImplementation(
    ({ id, method }) =>
      id !== undefined &&
      q.emit({
        id,
        result:
          method === 'initialize'
            ? {}
            : {
                thread: { id: 'T' },
                sandbox: { type: 'dangerFullAccess' },
                approvalPolicy: 'untrusted',
              },
      }),
  );
  await expect(rt.send(h, turn)).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(JSON.stringify(q.out)).not.toContain('turn/start');
  await registry.close();
});

it('L05 AC 23, 40 — distinct agents cannot spend the same last slot', async () => {
  const { deps, start, turn, spawn } = fixture();
  deps.limits = () => ({ maxProcesses: 1, idleProcessMinutes: 1, turnCapMinutes: 1 });
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  const pair = await Promise.allSettled([rt.start(start), rt.start({ ...start, agentId: 'b' })]);
  expect(pair.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
  expect(spawn).toHaveBeenCalledOnce();
  const first = pair[0];
  if (first?.status === 'fulfilled') {
    const h = first.value;
    await rt.dispose(h);
    await expect(rt.send(h, turn)).rejects.toMatchObject({ code: 'runtime.process_exited' });
  }
  await registry.close();
});

it('L05 AC 41 — bounds an unmetered turn and reports protocol failures without exposing child bytes', async () => {
  const {
    clock,
    deps,
    start,
    turn,
    peers: [p],
  } = fixture();
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  const h = await rt.start(start);
  await rt.send(h, turn);
  clock.advance(60000);
  expect(p.out).toContainEqual(expect.objectContaining({ method: 'turn/interrupt' }));
  p.stream.write('bad private frame\n');
  const events = await all(rt.events(h));
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'runtime.error',
      error: expect.objectContaining({ code: 'runtime.protocol_error' }),
    }),
  );
  expect(JSON.stringify(events)).not.toContain('private');
  await registry.close();
});

it.each([false, true])(
  'L05 AC 41 — the cap counts the minutes of the CLI, not those of an answer that is due (reports usage: %s)',
  async (reportsUsage) => {
    const {
      clock,
      deps,
      start,
      turn,
      launch,
      peers: [p],
    } = fixture();
    launch.reportsUsage = reportsUsage;
    let waiting = true;
    deps.waiting = ({ runId }) => runId === turn.runId && waiting;
    const registry = createExternalRuntimes(deps);
    const rt = registry.get('codex');
    await rt.send(await rt.start(start), turn);
    const interrupts = () => p.out.filter((m) => JSON.stringify(m).includes('turn/interrupt'));
    for (let minute = 0; minute < 90; minute++) clock.advance(60_000);
    expect(interrupts()).toHaveLength(0);
    waiting = false;
    for (let minute = 0; minute < 90; minute++) clock.advance(60_000);
    // The budgets are the limit of a CLI that reports what it uses.
    expect(interrupts()).toHaveLength(reportsUsage ? 0 : 1);
    await registry.close();
  },
);

it('L05 AC 16, 25 — idle expiry records exit once and dispatch checks the new credential revision', async () => {
  const {
    clock,
    deps,
    start,
    turn,
    peers: [p, q],
    launch,
  } = fixture();
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  const h = await rt.start(start);
  clock.advance(60000);
  await vi.waitFor(() => expect(deps.lifecycle).toHaveBeenCalledTimes(2));
  expect(p.proc.kill).toHaveBeenCalledOnce();
  await rt.resume(h);
  deps.launch = async () => ({ ...launch, revision: 'different' });
  await expect(rt.send(h, turn)).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  expect(JSON.stringify(q.out)).not.toContain('turn/start');
  await registry.close();
});

it('L05 AC 16, 25 — close while spawn is pending drains the late process and publishes exit once', async () => {
  const {
    deps,
    spawn,
    peers: [p],
    start,
  } = fixture();
  let deliver!: () => void;
  spawn.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = () => resolve(p.proc);
      }),
  );
  const registry = createExternalRuntimes(deps);
  const opening = registry.get('codex').start(start);
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
  const closing = registry.close();
  deliver();
  await expect(opening).rejects.toBeDefined();
  await closing;
  expect(p.proc.kill).toHaveBeenCalledOnce();
  expect(deps.lifecycle).toHaveBeenCalledTimes(2);
});

it('L05 AC 16 — an opaque handle exposes only the three identity fields', async () => {
  const { deps, start } = fixture();
  const registry = createExternalRuntimes(deps);
  const h = await registry.get('codex').start(start);
  try {
    expect(Object.keys(h).sort()).toEqual(['agentId', 'externalId', 'sessionId']);
  } finally {
    await registry.close();
  }
});
