import type { Client, ElicitRequestParams, ElicitResult } from '@modelcontextprotocol/client';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { ChangeFeed, Db, WriteTx } from '../../db';
import { KodaError, isKodaError, type Clock, type IdGenerator } from '../../kernel';
import type { McpServerPolicy, McpToolService } from '../ports';
import { question } from './questions';

export interface ElicitationDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  check(
    serverId: string,
    configHash: string,
    sessionId: string,
    caller: ConnectionCaller,
    runId?: string,
  ): void;
  recoverWaits?(tx: WriteTx, now: number): void;
  wait(input: {
    id: string;
    serverId: string;
    runId: string;
    sessionId: string;
    block: MessageBlockEntity;
    signal: AbortSignal;
    cancel(): void;
  }): Promise<void>;
  open(url: string): Promise<void>;
}
interface Context {
  runId: string;
  sessionId: string;
  clientId?: string | undefined;
  fail(error: KodaError): void;
}
interface Pending {
  policy: McpServerPolicy;
  context: Context;
  deadline: number;
  prompt: ReturnType<typeof question>;
  ready: Promise<void>;
  expire(): void;
  finish(result: ElicitResult, expired?: boolean): void;
  responding: boolean;
}
const lifetime = 10 * 60_000;
const expired = () => new KodaError('mcp.elicitation_expired');
const cancelled = { action: 'cancel' } as const;
export function createElicitations(deps: ElicitationDeps) {
  const { db, clock } = deps;
  const pending = new Map<string, Pending>();
  let closed = false;
  db.write((tx) => {
    const now = clock.now();
    deps.recoverWaits?.(tx, now);
    tx.conn
      .prepare("UPDATE mcp_elicitations SET state='expired',answered_at=? WHERE state='pending'")
      .run(now);
  });
  function record(id: string, serverId: string, mode: string, context?: Context) {
    return db.write(
      ({ conn }) =>
        conn
          .prepare(
            `INSERT INTO mcp_elicitations
     (id,server_id,session_id,run_id,mode,schema_json,state,created_at,answered_at)
     SELECT ?,id,?,?,?,'{}',?,?,? FROM mcp_servers WHERE id=?`,
          )
          .run(
            id,
            context?.sessionId ?? null,
            context?.runId ?? null,
            mode,
            context ? 'pending' : 'expired',
            clock.now(),
            context ? null : clock.now(),
            serverId,
          ).changes,
    );
  }
  async function elicit(
    policy: McpServerPolicy,
    _client: Client,
    params: ElicitRequestParams,
    signal: AbortSignal,
    context?: Context,
  ): Promise<ElicitResult> {
    const id = deps.ids.next('eli');
    const mode = params.mode ?? 'form';
    const { serverId } = policy;
    if (
      !context ||
      !db.conn
        .prepare(
          "SELECT 1 FROM runs WHERE id=? AND session_id=? AND status IN ('running','waiting_input')",
        )
        .get(context.runId, context.sessionId)
    ) {
      context?.fail(expired());
      record(id, serverId, mode);
      return cancelled;
    }
    const duplicate = [...pending.values()].some(
      (entry) => entry.context.runId === context.runId && entry.policy.serverId === serverId,
    );
    if (closed || signal.aborted || duplicate) {
      context.fail(expired());
      return cancelled;
    }
    const deadline = clock.now() + lifetime;
    let prompt: Pending['prompt'];
    try {
      prompt = question(id, deadline, params);
    } catch (error) {
      context.fail(isKodaError(error) ? error : new KodaError('rpc.invalid_input'));
      return { action: 'decline' };
    }
    if (!record(id, serverId, mode, context)) {
      context.fail(expired());
      return cancelled;
    }
    const controller = new AbortController();
    return new Promise<ElicitResult>((resolve) => {
      const expire = () => finish(cancelled, true);
      const cancelTimer = clock.setTimer(lifetime, expire);
      function finish(result: ElicitResult, timeout = false) {
        if (!pending.delete(id)) return;
        cancelTimer();
        signal.removeEventListener('abort', expire);
        const states = { accept: 'accepted', decline: 'declined', cancel: 'cancelled' };
        const state = timeout ? 'expired' : states[result.action];
        try {
          const updated = db.write(
            ({ conn }) =>
              conn
                .prepare(
                  "UPDATE mcp_elicitations SET state=?,answered_at=? WHERE id=? AND state='pending'",
                )
                .run(state, clock.now(), id).changes,
          );
          if (!updated || timeout) context?.fail(expired());
          resolve(updated ? result : cancelled);
        } catch {
          context?.fail(expired());
          resolve(cancelled);
        } finally {
          controller.abort();
        }
      }
      const entry: Pending = {
        context,
        policy,
        deadline,
        prompt,
        expire,
        finish,
        responding: false,
        ready: Promise.resolve(),
      };
      pending.set(id, entry);
      signal.addEventListener('abort', expire, { once: true });
      try {
        entry.ready = deps
          .wait({
            id,
            serverId,
            runId: context.runId,
            sessionId: context.sessionId,
            block: prompt.block,
            signal: controller.signal,
            cancel: expire,
          })
          .catch(expire);
      } catch {
        expire();
      }
    });
  }
  const respondElicitation: McpToolService['respondElicitation'] = async (
    { id, action, values },
    caller,
  ) => {
    const entry = pending.get(id);
    if (!entry) throw expired();
    await entry.ready;
    const { policy, context, prompt } = entry;
    function check() {
      if (!entry || pending.get(id) !== entry || clock.now() >= entry.deadline) throw expired();
      deps.check(policy.serverId, policy.configHash, context.sessionId, caller, context.runId);
    }
    check();
    if (entry.responding) throw expired();
    if (action === 'accept' && prompt.url && caller.principal !== 'local-desktop')
      throw new KodaError('rpc.forbidden');
    if (values && (action !== 'accept' || prompt.url)) throw new KodaError('rpc.invalid_input');
    const content = action === 'accept' ? prompt.validate?.(values) : undefined;
    entry.responding = true;
    if (action === 'accept' && prompt.url) {
      try {
        await deps.open(prompt.url);
        check();
      } catch {
        entry.expire();
        throw expired();
      }
    }
    entry.finish({ action, ...(content ? { content } : {}) });
    return { value: { ok: true as const }, changeSeq: deps.feed.head() };
  };
  function invalidate(serverId: string) {
    for (const entry of pending.values()) if (entry.policy.serverId === serverId) entry.expire();
  }
  function close() {
    closed = true;
    for (const entry of pending.values()) entry.expire();
  }
  return { elicit, respondElicitation, invalidate, close };
}
