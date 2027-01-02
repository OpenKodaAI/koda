import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { TOOL_CLASSES } from '@koda/contracts/entities/tool';
import { runRoot } from '../../artifacts';
import type { buildNativeAccess } from './m6-native-access';
import type { createAccountWait } from './m5-account-wait';
import { isKodaError, KodaError } from '../../kernel';
import {
  classifyPostgres,
  type PostgresConnector,
  type AccountManager,
  type NativeConnectors,
} from '../../integrations';
import type { createMcpTools, createMcpFrames, McpCall, McpOperation } from '../../mcp';
import {
  canonicalJson,
  type EffectiveToolDefinition,
  type DynamicToolTarget,
  type DynamicToolSource,
  type ToolCallRequest,
} from '../../tools';
import type { M3Area } from './m3';
import { definitionSource } from './m5-definitions';
import type { DefinitionDeps } from './m5-operations';
import type { BridgeToolAccess } from './m7-bridge-tools';
import type { serviceCardBuilder } from './m5-service-cards';
import type { VendorCalls, VendorToolCall } from './m7-vendor-writes';

export interface DispatchDeps {
  access?: ReturnType<typeof buildNativeAccess>;
  /** Files and facts for the tools of the chat bridges. */
  bridges?: BridgeToolAccess;
  m3: M3Area;
  challenged: WeakSet<McpOperation>;
  /** Absent on a host: a sign-in happens on its desktop (L16 §5.11). */
  wait?(): ReturnType<typeof createAccountWait>;
  accounts: AccountManager;
  native: NativeConnectors;
  postgres: PostgresConnector;
  tools: Pick<ReturnType<typeof createMcpTools>, 'call'>;
  frames(): Pick<ReturnType<typeof createMcpFrames>, 'enrich'>;
  definitions: DefinitionDeps;
  /** What a run makes at a vendor starts none of the automations that made it (L18 §5.12). */
  vendorCalls: VendorCalls;
  /** What the person sees of an answer: pictures and the card of its service (L08 §9.4). */
  shown: ReturnType<typeof serviceCardBuilder>;
}

function changed(): never {
  throw new KodaError('mcp.tool_changed');
}

function actorFor(
  d: DispatchDeps,
  call: ToolCallRequest,
  signal: AbortSignal,
): NonNullable<McpCall['actor']> {
  const { agentId, sessionId, runId } = call;
  const run = d.m3.guardrails.runs.forRun(runId);
  if (!run || run.sessionId !== sessionId || run.agentId !== agentId)
    throw new KodaError('guardrail.denied');
  const external = run.instructionSource === 'external';
  const workingRoot = runRoot(run.outputDir, {
    external,
    conversationId: run.conversationId ?? '',
  });
  return {
    agentId,
    sessionId,
    runId,
    workingRoot,
    hostId: run.hostId,
    caller: { principal: `agent:${agentId}`, clientId: runId, signal },
  };
}

function delivered(value: unknown) {
  return JSON.stringify(value ?? null);
}

export function dynamicTools(d: DispatchDeps) {
  const source = definitionSource(d.definitions);
  function active(
    def: EffectiveToolDefinition,
    target: DynamicToolTarget,
    call: ToolCallRequest,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    call.app?.check();
    const scope = {
      agentId: call.agentId,
      sessionId: call.sessionId,
      runId: call.runId,
      ...(call.app && target.serverId ? { appServerId: target.serverId } : {}),
    };
    const live = d.m3.tools.registry.dynamic(def.name, scope);
    if (
      !live ||
      live.hash !== def.hash ||
      live.originRef !== def.originRef ||
      canonicalJson(live.effectiveClasses) !== canonicalJson(def.effectiveClasses)
    )
      return changed();
    const current = source.check(live, target, call);
    const identity = canonicalJson([live.effectiveClasses, current.grant ?? null, current.args]);
    return { ...current, identity };
  }
  async function invoke(
    def: EffectiveToolDefinition,
    target: DynamicToolTarget,
    call: ToolCallRequest,
    signal: AbortSignal,
    search: boolean,
    actor: McpCall['actor'],
  ) {
    const { op, args, identity } = active(def, target, call, signal);
    function guard() {
      if (active(def, target, call, signal).identity !== identity) changed();
    }
    const { agentId, runId, sessionId } = call;
    const { accountId, serverId } = target;
    const vendor = (id: string): Omit<VendorToolCall, 'integrationId'> => ({
      stepId: call.stepId,
      runId,
      accountId: id,
      tool: op.raw,
      classes: def.effectiveClasses,
      timeoutMs: def.timeoutMs,
    });
    if (!serverId) {
      if (call.app || !accountId || !op.integrationId || search)
        throw new KodaError('guardrail.denied');
      const input = { agentId, runId, accountId, integrationId: op.integrationId, tool: op.raw };
      const result = await d.accounts.withActivity(input, async () => {
        const scope = d.access?.({
          call,
          tool: op.raw,
          args,
          accountId,
          integrationId: input.integrationId,
          classes: def.effectiveClasses,
          guard,
          signal: d.accounts.activeSignal(accountId, signal),
        });
        const context = {
          ...(await d.accounts.nativeContext(accountId, signal)),
          ...d.bridges?.(call, input.integrationId, accountId),
        };
        guard();
        if (context.integrationId !== op.integrationId) changed();
        if (op.integrationId === 'postgres')
          return d.postgres.execute(context, op.raw, args, guard);
        return d.vendorCalls.run(
          { ...vendor(accountId), integrationId: input.integrationId },
          () => d.native.execute(scope ? scope(context) : context, op.raw, args),
          ({ vendorItemId }) => vendorItemId ?? null,
        );
      });
      return { op, args, value: result.data };
    }

    let blocks: MessageBlockEntity[] | undefined;
    const send = () =>
      d.tools.call({
        id: serverId,
        name: op.raw,
        hash: op.hash,
        args,
        signal: accountId ? d.accounts.activeSignal(accountId, signal) : signal,
        actor,
        guard,
        async after(policy, client, value) {
          if (!actor || !op.resourceUri || value.isError || search) return;
          guard();
          blocks = await d.frames().enrich({
            agentId,
            runId,
            sessionId,
            caller: actor.caller,
            policy,
            client,
            toolCallId: call.stepId,
            resourceUri: op.resourceUri,
          });
        },
      });
    const { integrationId } = op;
    const result =
      accountId && integrationId && !search
        ? await d.vendorCalls.run({ ...vendor(accountId), integrationId }, send, (answer) =>
            answer.isError === true
              ? undefined
              : d.vendorCalls.createdId(
                  { integrationId, tool: op.raw },
                  answer.structuredContent ?? answer.content,
                ),
          )
        : await send();
    return {
      op,
      args,
      value: search ? result.structuredContent : (result.structuredContent ?? result.content),
      isError: result.isError === true,
      blocks,
    };
  }
  async function dispatch(
    def: EffectiveToolDefinition,
    target: DynamicToolTarget,
    call: ToolCallRequest,
    signal: AbortSignal,
    search = false,
  ) {
    const actor = call.app ? undefined : actorFor(d, call, signal);
    try {
      return await invoke(def, target, call, signal, search, actor);
    } catch (error) {
      if (
        !actor ||
        !d.wait ||
        !target.accountId ||
        !isKodaError(error) ||
        signal.aborted ||
        d.challenged.has(actor)
      )
        throw error;
      const { runId, sessionId, agentId } = call;
      const input = {
        runId,
        sessionId,
        agentId,
        accountId: target.accountId,
        integrationId: def.originRef,
      };
      if (error.code === 'vault.locked') d.wait().hold(input, signal);
      if (
        (error.code === 'integrations.account_expired' || error.code === 'mcp.auth_required') &&
        d.accounts.account(input.integrationId, input.accountId).status === 'expired'
      )
        await d.wait().request(input, signal);
      throw error;
    }
  }
  const dynamic: DynamicToolSource = {
    ...source,
    visible: ({ runId }) =>
      runId ? d.m3.guardrails.policy.guardrails.visibleClasses(runId) : TOOL_CLASSES,
    async classify(def, target, call) {
      if (target.serverId || def.origin !== 'integration' || def.originRef !== 'postgres')
        return [];
      const { op, args } = source.check(def, target, call);
      const classes = await classifyPostgres(op.raw, args);
      source.check(def, target, call);
      return classes;
    },
    async execute(def, target, call, signal) {
      const result = await dispatch(def, target, call, signal);
      // The frame of an app shows its own answer.
      const plain = result.isError === true || call.app !== undefined;
      const { value, card } = plain
        ? { value: result.value, card: undefined }
        : await d.shown({
            call,
            signal,
            accountId: target.accountId,
            integrationId: result.op.integrationId,
            tool: result.op.raw,
            args: result.args,
            value: result.value,
          });
      const blocks = [...(result.blocks ?? []), ...(card ? [card] : [])];
      return {
        text: delivered(value),
        ...(result.isError ? { isError: true } : {}),
        ...(blocks.length ? { blocks } : {}),
      };
    },
  };
  return { dynamic, dispatch, source };
}

export function lateTools(live: () => DynamicToolSource): DynamicToolSource {
  return {
    list: (ctx) => live().list(ctx),
    lookup: (name, ctx) => live().lookup(name, ctx),
    visible: (ctx) => live().visible?.(ctx) ?? [],
    target: (def, call) => live().target(def, call),
    classify: (...args) => live().classify?.(...args) ?? Promise.resolve([]),
    execute: (...args) => live().execute(...args),
  };
}
