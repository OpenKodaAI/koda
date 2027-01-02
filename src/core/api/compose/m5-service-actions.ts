import type { AccountIdSchema } from '@koda/contracts/entities/integrations';
import { ServiceBlockSchema, type ServiceBlockEntity } from '@koda/contracts/entities/service-card';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import {
  SERVICE_ONCE_ACTIONS,
  SERVICE_TEXT_ACTIONS,
  type ServiceAction,
} from '@koda/contracts/service-cards';
import type * as z from 'zod';
import type { EngineRuns } from '../../engine';
import {
  planAction,
  type AccountManager,
  type createIntegrationPolicy,
  type NativeConnectors,
  type PlannedAction,
  type Runnable,
} from '../../integrations';
import { KodaError, toIso } from '../../kernel';
import { toolTakes, type createMcpTools } from '../../mcp';
import type { M3Area } from './m3';
import { operations, type DefinitionDeps, type Operation } from './m5-operations';
import type { Kernel } from './types';

type AccountId = z.infer<typeof AccountIdSchema>;
type Input = KodaInputs['integrations']['act'];

export interface ServiceActionDeps {
  m3: M3Area;
  definitions: DefinitionDeps;
  policy: Pick<ReturnType<typeof createIntegrationPolicy>, 'personRuns'>;
  accounts: AccountManager;
  native: NativeConnectors;
  tools: Pick<ReturnType<typeof createMcpTools>, 'call'>;
  writer(): Pick<EngineRuns['writer'], 'updateIn'>;
}

function accepts(schema: Record<string, unknown>, args: Record<string, unknown>): boolean {
  try {
    return toolTakes(schema, args);
  } catch {
    return false;
  }
}

/**
 * What the person does to an item of a service from its card (L16 §5.14). The click is the
 * permission: no agent asks for it, so there is no approval. The Core takes the item from the
 * stored card and writes the arguments itself, so the client says only which button it was.
 */
export function serviceActions(k: Kernel, deps: ServiceActionDeps) {
  const running = new Set<string>();

  /** The live tool of an integration, as the account of the card has it. */
  function operation(integrationId: string, accountId: string, tool: string): Operation | null {
    for (const op of operations(deps.definitions)) {
      if (op.integrationId !== integrationId || op.raw !== tool) continue;
      if (op.target.serverId && op.target.accountId !== accountId) continue;
      const allowed = deps.policy.personRuns(
        {
          id: integrationId,
          name: tool,
          schema: op.schema,
          classes: op.declared,
          ...(op.target.serverId ? { definitionHash: op.hash } : {}),
        },
        accountId,
      );
      if (allowed) return op;
    }
    return null;
  }

  function runnable(integrationId: string, accountId: string): Runnable {
    const known = new Map<string, Operation | null>();
    return (tool, args) => {
      if (!known.has(tool)) known.set(tool, operation(integrationId, accountId, tool));
      const op = known.get(tool);
      return !!op && accepts(op.schema, args);
    };
  }

  const stored = k.db.conn
    .prepare<[string, string], string>(
      `select json_extract(m.blocks, ?) from messages m
         join conversations c on c.id = m.conversation_id and c.deleted_at is null
        where m.id = ? and m.author_kind = 'agent' and m.branch = 'current'
          and m.status not in ('deleted', 'superseded')`,
    )
    .pluck();

  function cardAt(messageId: string, block: number): ServiceBlockEntity {
    const raw = stored.get(`$[${block}]`, messageId);
    if (raw === undefined) throw new KodaError('message.not_found', { params: { id: messageId } });
    const card = ServiceBlockSchema.safeParse(JSON.parse(raw ?? 'null')).data;
    if (!card) throw new KodaError('db.conflict');
    return card;
  }

  function check() {
    if (deps.m3.safety.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
  }

  async function run(
    integrationId: string,
    accountId: string,
    { tool, args }: PlannedAction,
    signal: AbortSignal,
  ): Promise<unknown> {
    const op = operation(integrationId, accountId, tool);
    if (!op) throw new KodaError('integrations.scope_missing', { params: { scope: tool } });
    const { serverId } = op.target;
    if (!serverId)
      return deps.accounts.withActivity({ integrationId, accountId, tool }, async () => {
        const context = await deps.accounts.nativeContext(accountId as AccountId, signal);
        check();
        return (await deps.native.execute(context, tool, args)).data;
      });
    const answer = await deps.tools.call({
      id: serverId,
      name: tool,
      hash: op.hash,
      args,
      signal: deps.accounts.activeSignal(accountId, signal),
      guard() {
        check();
        if (operation(integrationId, accountId, tool)?.hash !== op.hash)
          throw new KodaError('mcp.tool_changed');
      },
    });
    if (answer.isError === true) throw new KodaError('mcp.tool_error');
    return answer.structuredContent ?? answer.content;
  }

  /** The card can have got more items meanwhile, so the item is found again by its id. */
  function finish(input: Input, plan: PlannedAction, answer: unknown) {
    const card = cardAt(input.messageId, input.block);
    const at = toIso(k.clock.now());
    const items = card.items.map((item) => {
      if (item.ref !== input.ref) return item;
      const { actions = [], ...rest } = item;
      const left = actions.filter((action) => !ends(input.action, action));
      return {
        ...rest,
        ...plan.after(answer),
        ...(left.length ? { actions: left } : {}),
        done: { action: input.action, at },
      };
    });
    return k.db.write((tx) => {
      deps
        .writer()
        .updateIn(tx, input.messageId, input.block, { ...card, items }, 'integrations.act');
      return { value: { ok: true as const }, changeSeq: k.feed.head() };
    });
  }

  async function act(input: Input, caller: ConnectionCaller) {
    check();
    const key = [input.messageId, input.block, input.ref].join(':');
    if (running.has(key)) throw new KodaError('db.conflict');
    const card = cardAt(input.messageId, input.block);
    const item = card.items.find(({ ref }) => ref === input.ref);
    const { accountId, integrationId } = card;
    if (!item?.actions?.includes(input.action) || !accountId) throw new KodaError('db.conflict');
    if (SERVICE_TEXT_ACTIONS.includes(input.action) && !input.text?.trim())
      throw new KodaError('rpc.invalid_input');
    const plan = planAction(
      integrationId,
      item,
      input.action,
      input.text,
      runnable(integrationId, accountId),
    );
    if (!plan) throw new KodaError('tool.unavailable');
    running.add(key);
    try {
      const signal = caller.signal ?? new AbortController().signal;
      const answer = await run(integrationId, accountId, plan, signal);
      return finish(input, plan, answer);
    } finally {
      running.delete(key);
    }
  }

  return { act, runnable };
}

/** After an item was deleted, cancelled or sent nothing else can be done to it, and some things are done once. */
function ends(done: ServiceAction, other: ServiceAction): boolean {
  if (done === 'delete' || done === 'cancel' || done === 'send') return true;
  return done === other && SERVICE_ONCE_ACTIONS.includes(done);
}
