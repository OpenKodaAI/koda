import {
  createRuntimeMediation,
  type ExternalStart,
  type ExternalTurn,
  type RuntimeMediation,
} from '../../runtimes';
import { blocked, type RuntimeAccess } from './m6-bridge-access';
import { runtimeActions, type TurnScope } from './m6-bridge-actions';
import { runtimeClient } from './m6-bridge-client';
import type { M6BridgeDeps } from './m6-bridge';
import type { Kernel } from './types';

export function enterBridgeTurn(
  k: Kernel,
  d: M6BridgeDeps,
  context: {
    start: ExternalStart;
    turn: ExternalTurn;
    pid: number;
    externalId: string;
    access: RuntimeAccess;
    signal: AbortSignal;
    owned(): boolean;
    ids: Set<string>;
  },
) {
  const { start, turn, pid, access, ids } = context;
  const stopped = new AbortController();
  const signal = AbortSignal.any([context.signal, turn.signal, start.signal, stopped.signal]);
  const active = () => context.owned() && !stopped.signal.aborted && access.active(turn, pid);
  if (signal.aborted || !active()) throw blocked();
  const scope: TurnScope = {
    ...context,
    signal,
    active,
    remember(id) {
      if (!ids.has(id) && ids.size >= 4096) throw blocked();
      ids.add(id);
    },
  };
  const actions = runtimeActions(k, d, scope);
  const client = runtimeClient(k, d, scope, actions.run);
  const mediation = createRuntimeMediation({
    clock: k.clock,
    ids: k.ids,
    db: k.db,
    guardrails: d.m3.guardrails.policy.guardrails,
    taint: d.m3.guardrails.policy.taint,
    active: (s, t, p) => s === start && t === turn && p === pid && active(),
    classes: (name) => access.classes(turn.runId, name),
    definitions: () => access.tools(turn.runId),
    run: actions.run,
    clientTool: client.invoke,
    ask: actions.ask,
    settle: actions.settle,
    audit: actions.audit,
    relay: (_, id) => scope.remember(id),
  });
  const pending = new Set<Promise<unknown>>();
  async function track<T>(work: Promise<T>) {
    pending.add(work);
    try {
      return await work;
    } finally {
      pending.delete(work);
    }
  }
  const combine = (parent: AbortSignal) => AbortSignal.any([signal, parent]);
  const callbacks: RuntimeMediation = {
    ...mediation,
    permission: (s, t, r, a) => track(mediation.permission(s, t, r, combine(a))),
    hook: (s, t, r, a) => track(mediation.hook(s, t, r, combine(a))),
    prompt: (s, t, r, a) => track(mediation.prompt(s, t, r, combine(a))),
    call: (s, t, r, a) => track(mediation.call(s, t, r, combine(a))),
    clientTool: (s, t, r, a) => track(mediation.clientTool(s, t, r, combine(a))),
  };
  const revoke = () => stopped.abort();
  const off = k.bus.on('feed.appended', () => {
    if (!active()) revoke();
  });
  const offKill = d.m3.safety.killSwitch.subscribe((engaged) => {
    if (engaged) revoke();
  });
  return {
    turn,
    callbacks,
    revoke,
    active: () => !signal.aborted && active(),
    async finished(id: string, ok: boolean, message?: string) {
      if (!active()) throw blocked();
      await mediation.finished(start, turn, id, ok);
      actions.finished(id, ok, message);
    },
    async close() {
      off();
      offKill();
      revoke();
      await Promise.allSettled(pending);
      try {
        actions.close();
      } finally {
        await client.close();
      }
    },
  };
}
