import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { UsageCounts } from '@koda/contracts/entities/usage';
import { KodaError, type CancelTimer } from '../../kernel';
import type {
  ExternalStart,
  ExternalKind,
  ExternalOneShot,
  ExternalRuntime,
  RuntimeHandle,
} from '../ports';
import type { AdapterDeps, ExternalRuntimes } from './ports';
import { Session } from './session';

export type * from './ports';
export { codexModels } from './usage';

function kindOf(key: InstallKind): ExternalKind {
  if (key === 'claude-cli' || key === 'codex' || key === 'copilot') return key;
  return 'acp';
}

async function collect(session: Session, input: ExternalOneShot) {
  await session.send({
    message: input.prompt,
    signal: input.signal,
    runId: 'role',
    turnId: 'role',
  });
  let text = '';
  const counts: UsageCounts = {};
  if (!session.last) throw new KodaError('runtime.process_exited');
  for await (const event of session.last.events()) {
    if (event.type === 'text.delta') text += event.text;
    if (event.type === 'usage.reported')
      for (const [field, value] of Object.entries(event.usage)) {
        const key = field as keyof UsageCounts;
        counts[key] = (counts[key] ?? 0) + value;
      }
    if (event.type === 'turn.completed' && event.stopReason !== 'end')
      throw new KodaError('runtime.protocol_error');
  }
  if (!text.trim()) throw new KodaError('runtime.protocol_error');
  return { text, usage: Object.keys(counts).length ? counts : null };
}

export function createExternalRuntimes(deps: AdapterDeps): ExternalRuntimes {
  const sessions = new Map<RuntimeHandle, Session>();
  const reserved = new Set<Session>();
  let closed = false;
  async function reserve(session: Session) {
    if (closed) throw new KodaError('runtime.killed');
    const host = session.start.hostId;
    const occupied = Array.from(sessions.values()).filter(
      (s) => s !== session && s.start.hostId === host && (s.process || reserved.has(s)),
    );
    const excess = occupied.length - deps.limits().maxProcesses + 1;
    const idle = occupied
      .filter((s) => s.idle !== null)
      .sort((a, b) => Number(a.idle) - Number(b.idle));
    if (excess > idle.length)
      throw new KodaError('limit.reached', { params: { limit: 'runtimes.maxProcesses' } });
    reserved.add(session);
    if (excess > 0) await Promise.all(idle.slice(0, excess).map((s) => s.evict()));
  }
  function get(kind: ExternalKind): ExternalRuntime {
    function own(h: RuntimeHandle) {
      const session = sessions.get(h);
      if (!session || session.kind !== kind) throw new KodaError('runtime.process_exited');
      return session;
    }
    function create(input: ExternalStart, shot = false) {
      if (kindOf(input.installation) !== kind || closed)
        throw new KodaError('runtime.blocked_by_policy');
      const session: Session = new Session(input, kind, deps, () => reserve(session), shot);
      sessions.set(session.handle, session);
      return session;
    }
    async function dispose(s: Session) {
      try {
        await s.dispose();
      } finally {
        sessions.delete(s.handle);
        reserved.delete(s);
      }
    }
    return {
      kind,
      capabilities: ({ credentialId }) => deps.capabilities(kind, credentialId),
      async start(input) {
        const s = create(input);
        try {
          await s.open();
          return s.handle;
        } catch (e) {
          await dispose(s);
          throw e;
        } finally {
          reserved.delete(s);
        }
      },
      async send(h, input) {
        const s = own(h);
        try {
          await s.send(input);
        } finally {
          reserved.delete(s);
        }
      },
      steer: (h, input) => own(h).steer(input),
      async interrupt(h) {
        own(h).interrupt();
      },
      async resume(h) {
        const s = own(h);
        try {
          await s.open();
        } finally {
          reserved.delete(s);
        }
      },
      compact: (h) => own(h).compact(),
      async dispose(h) {
        if (sessions.has(h)) await dispose(own(h));
      },
      events(h) {
        const last = own(h).last;
        if (!last) throw new KodaError('agent.busy');
        return last.events();
      },
      async oneShot(input) {
        const start = await deps.oneShotStart(kind, input);
        if (
          start.resumeExternalId !== undefined ||
          start.credentialId !== input.credentialId ||
          kindOf(start.installation) !== kind ||
          closed
        )
          throw new KodaError('runtime.blocked_by_policy');
        const scratch = await deps.scratch(start);
        if (closed) {
          await scratch.close();
          throw new KodaError('runtime.killed');
        }
        const s = create(
          {
            ...start,
            model: input.model,
            permissionMode: 'plan',
            instructions: input.system,
            cwd: scratch.dir,
            bridge: null,
            signal: input.signal,
          },
          true,
        );
        let cancel: CancelTimer = () => {};
        const deadline = new Promise<never>((_, reject) => {
          cancel = deps.clock.setTimer(60000, () => reject(new KodaError('runtime.start_timeout')));
        });
        try {
          return await Promise.race([collect(s, input), deadline]);
        } finally {
          cancel();
          try {
            await dispose(s);
          } finally {
            await scratch.close();
          }
        }
      },
    };
  }
  return {
    get,
    select: (key) => get(kindOf(key)),
    async close() {
      closed = true;
      await Promise.all(Array.from(sessions.values(), (s) => s.dispose()));
      sessions.clear();
      reserved.clear();
    },
  };
}
