import { vi } from 'vitest';
import type { RuntimeCapabilities, RuntimeEvent } from '@koda/contracts/entities/runtime';
import type { ExternalRuntime, ExternalStart, ExternalTurn, RuntimeHandle } from '../../runtimes';
import type { CliEngine } from './index';

export function scriptedPeer(engine: () => CliEngine) {
  const caps: RuntimeCapabilities = {
    resume: true,
    compact: true,
    steer: 'native',
    oneShot: false,
    models: ['model-a'],
    permissionModes: ['plan', 'ask', 'auto-edit', 'full-access'],
    enforcement: [],
    fullAccess: { ackRequired: false, unenforced: [] },
  };
  const starts: ExternalStart[] = [],
    turns: ExternalTurn[] = [];
  const held = new Map<RuntimeHandle, { start: ExternalStart; pid: number; turn?: ExternalTurn }>();
  let pid = 100;
  const script = {
    async *events(turn: ExternalTurn): AsyncGenerator<RuntimeEvent> {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      yield { type: 'text.delta', blockId: 't', text: 'ok' };
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'end' };
    },
  };
  const exit = (handle: RuntimeHandle) => {
    const owner = held.get(handle)!;
    engine().lifecycle(owner.start, {
      type: 'exited',
      pid: owner.pid,
      externalId: handle.externalId,
    });
  };
  const boot = async (handle: RuntimeHandle, start: ExternalStart) => {
    const id = ++pid;
    held.set(handle, { start, pid: id });
    engine().lifecycle(start, { type: 'started', pid: id, externalId: null });
    await engine().established(start, id, handle.externalId!);
  };
  const peer: ExternalRuntime = {
    kind: 'codex',
    capabilities: async () => caps,
    async start(start) {
      starts.push(start);
      const handle = {
        agentId: start.agentId,
        sessionId: start.sessionId,
        externalId: start.resumeExternalId ?? 'thread-' + pid,
      };
      await boot(handle, start);
      return handle;
    },
    async resume(handle) {
      await boot(handle, held.get(handle)!.start);
    },
    async send(handle, turn) {
      turns.push(turn);
      held.get(handle)!.turn = turn;
    },
    events: (handle) => script.events(held.get(handle)!.turn!),
    interrupt: vi.fn(async () => {}),
    steer: vi.fn(async () => 'injected' as const),
    compact: vi.fn(async () => 'started' as const),
    async dispose(handle) {
      exit(handle);
      held.delete(handle);
    },
    oneShot: vi.fn(async () => ({ text: 'role', usage: null })),
  };
  return { peer, starts, turns, script, held, caps, exit };
}
