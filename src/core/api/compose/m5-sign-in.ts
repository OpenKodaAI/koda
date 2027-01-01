import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { EngineRuns } from '../../engine';
import type { InboxService } from '../../inbox';
import { KodaError } from '../../kernel';
import type { McpAuthTarget, McpSignInAttempt } from '../../mcp';
import type { M3Area } from './m3';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';
import { bindPeer, ownerKey, required } from './m5-sign-in-peer';
import { signInRuns } from './m5-sign-in-runs';

export interface McpSignInDeps {
  m3: M3Area;
  runner: RunnerArea;
  engineRuns: EngineRuns;
  inbox: InboxService;
}
interface Operation {
  runId: string;
  sessionId: string;
  caller: ConnectionCaller;
}
interface Pending {
  attach(next: McpAuthTarget): McpSignInAttempt;
  cancel(): void;
}
const deadlineMs = 10 * 60 * 1000;

export function createMcpSignIn(k: Kernel, deps: McpSignInDeps) {
  const runs = signInRuns(k, deps);
  const pending = new Map<string, Pending>();
  let closed = false;
  async function authorize(
    { runId, sessionId }: Operation,
    target: McpAuthTarget,
    signal: AbortSignal,
  ) {
    if (closed || signal.aborted) throw new KodaError('rpc.cancelled');
    const peer = bindPeer(k.db, target);
    if (pending.has(peer.key)) throw required();
    const request = { runId, sessionId, requestId: k.ids.ulid() };
    const attempt = new AbortController();
    const scopes = [...new Set(target.scopes)];
    const deadline = k.clock.now() + deadlineMs;
    runs.open(request, peer.href);
    let resolve!: () => void;
    let reject!: (e: KodaError) => void;
    const result = new Promise<void>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    let claimed = false;
    let finished = false;
    const stopTimer = k.clock.setTimer(deadlineMs, cancel);
    const off = k.bus.on('feed.appended', () =>
      k.db.whenIdle(() => {
        if (!finished && !valid()) cancel();
      }),
    );
    function valid() {
      const state = runs.state(request);
      return (
        !closed &&
        !signal.aborted &&
        k.clock.now() < deadline &&
        peer.valid() &&
        (state === 'waiting_input' || state === 'paused')
      );
    }
    function detach() {
      finished = true;
      pending.delete(peer.key);
      off();
      stopTimer();
      signal.removeEventListener('abort', cancel);
    }
    function cancel() {
      if (finished) return;
      detach();
      attempt.abort();
      k.db.whenIdle(() => {
        try {
          if (k.db.conn.open) k.db.write((tx) => runs.finish(tx, request, 'expired'));
        } finally {
          reject(required());
        }
      });
    }
    function check(issuer: string) {
      if (finished || !valid()) throw required();
      peer.check(issuer);
    }
    function attach(next: McpAuthTarget): McpSignInAttempt {
      if (claimed || !valid() || !peer.matches(next)) throw required();
      claimed = true;
      return {
        signal: attempt.signal,
        scopes,
        check,
        cancel,
        commit(tx, owner, issuer) {
          check(issuer);
          if (ownerKey(owner) !== peer.key) throw required();
          runs.finish(tx, request, 'answered');
          tx.afterCommit(() => {
            detach();
            resolve();
          });
        },
      };
    }
    pending.set(peer.key, { attach, cancel });
    signal.addEventListener('abort', cancel, { once: true });
    if (!valid()) cancel();
    return result;
  }
  return {
    authorize,
    signIn(target: McpAuthTarget, caller: ConnectionCaller) {
      if (caller.principal !== 'local-desktop' || !caller.clientId || caller.signal?.aborted)
        throw new KodaError('rpc.forbidden');
      return pending.get(ownerKey(target.owner))?.attach(target);
    },
    recover: runs.recover,
    close() {
      closed = true;
      for (const entry of pending.values()) entry.cancel();
    },
  };
}
