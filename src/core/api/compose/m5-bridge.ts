import { isKnownErrorCode } from '@koda/contracts/errors';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import type { McpFrameDeps } from '../../mcp';
import type { DynamicToolSource, ToolCallRequest } from '../../tools';
import type { Kernel } from './types';
import { frameAccess } from './m5-bridge-access';
import { createFrameWait, type FrameWaitDeps } from './m5-bridge-wait';

type FrameInput = Parameters<McpFrameDeps['invoke']>[0];
export interface M5BridgeDeps extends FrameWaitDeps {
  checkServer(
    serverId: string,
    configHash: string,
    agentId: string,
    sessionId: string,
    caller: ConnectionCaller,
  ): void;
  resolveTool(input: FrameInput): {
    toolName: string;
    args: Record<string, unknown>;
    accountId: string | null;
  };
  dynamic: DynamicToolSource;
}

/** A gesture is lost with its frame. Never resurrect the step as a normal model approval. */
function recoverActions(k: Kernel, deps: M5BridgeDeps) {
  const orphaned = k.db.conn
    .prepare(
      `select step_id, approval_id, run_id, session_id from tool_calls
   where view_kind='mcp-app' and status='awaiting_approval'`,
    )
    .all() as { step_id: string; approval_id: string; run_id: string; session_id: string }[];
  if (!orphaned.length) return;
  k.db.write((tx) => {
    for (const row of orphaned) {
      const { step_id: stepId, run_id: runId, session_id: sessionId } = row;
      deps.m3.safety.approvals.cancelApp(tx, row.approval_id);
      tx.conn
        .prepare("update tool_calls set status='cancelled',ended_at=? where step_id=?")
        .run(k.clock.now(), stepId);
      deps.runner.driver.toolLog.setStepStatus(tx, stepId, 'cancelled', k.clock.now());
      deps.runner.driver.toolLog.append(tx, {
        runId,
        sessionId,
        stepId,
        type: 'tool.cancelled',
        payload: { runId, stepId, reason: 'core_restart' },
      });
    }
  });
}

export function createM5Bridge(k: Kernel, deps: M5BridgeDeps) {
  const closing = new AbortController();
  const access = frameAccess(k, deps, closing.signal);
  const watch = k.db.conn
    .prepare("select id from approvals where step_id=? and state='pending' and kind='tool'")
    .pluck();
  const producedBy = k.db.conn.prepare(
    'select 1 from tool_calls where step_id=? and integration_account_id is ?',
  );
  const actions = new Map<string, AbortController>();
  const pending = new Set<Promise<unknown>>();
  const { killSwitch, approvals } = deps.m3.safety;
  const abort = () => {
    for (const action of actions.values()) action.abort();
  };
  const off = killSwitch.subscribe((engaged) => {
    if (engaged) abort();
  });
  recoverActions(k, deps);

  const run: McpFrameDeps['invoke'] = async (input, caller) => {
    const { runId, sessionId, agentId, serverId, configHash } = input;
    const action = new AbortController();
    const signal = AbortSignal.any([
      action.signal,
      input.signal,
      closing.signal,
      ...(caller.signal ? [caller.signal] : []),
    ]);
    const check = () => {
      if (signal.aborted || killSwitch.isEngaged()) throw new KodaError('mcp.app_disabled');
      input.authorize();
    };
    check();
    access.check(serverId, configHash, sessionId, caller);
    access.checkFrame(input);
    if (actions.has(runId)) throw new KodaError('db.conflict');
    const { toolName, args, accountId } = deps.resolveTool(input);
    const def = deps.dynamic.lookup(toolName, { agentId, sessionId, runId, appServerId: serverId });
    if (!def || def.name !== toolName) throw new KodaError('mcp.app_tool_foreign');
    const stepId = k.ids.next('stp');
    const call: ToolCallRequest = {
      runId,
      sessionId,
      agentId,
      toolName,
      stepId,
      args,
      providerCallId: null,
      app: { check, target: { serverId, accountId, configHash } },
    };
    const target = deps.dynamic.target(def, call);
    if (
      !producedBy.get(input.toolCallId, accountId) ||
      target.serverId !== serverId ||
      target.accountId !== accountId ||
      target.configHash !== configHash
    )
      throw new KodaError('mcp.app_tool_foreign');
    actions.set(runId, action);
    const changed = () => {
      try {
        check();
      } catch {
        action.abort();
      }
    };
    const offChange = k.bus.on('feed.appended', changed);
    try {
      const result = await deps.runner.pipeline().run(call, signal);
      check();
      if (result.status !== 'done')
        throw new KodaError(
          result.errorCode && isKnownErrorCode(result.errorCode)
            ? result.errorCode
            : 'tool.unavailable',
        );
      return { content: [{ type: 'text', text: result.modelResult }] };
    } finally {
      offChange();
      actions.delete(runId);
      const id = k.db.conn.open ? watch.get(stepId) : null;
      if (typeof id === 'string') k.db.write((tx) => approvals.cancelApp(tx, id));
    }
  };

  const invoke: McpFrameDeps['invoke'] = async (i, c) => {
    const work = run(i, c);
    pending.add(work);
    try {
      return await work;
    } finally {
      pending.delete(work);
    }
  };
  return {
    ...access,
    invoke,
    ...createFrameWait(k, deps, closing.signal),
    async close() {
      closing.abort();
      off();
      await Promise.allSettled([...pending]);
    },
  };
}
