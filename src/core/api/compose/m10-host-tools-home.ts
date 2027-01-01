import * as z from 'zod';
import type { BundleMcpTool, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import type { HostHome } from '../../host-side/home';
import { isKnownErrorCode } from '@koda/contracts/errors';
import { KodaError } from '../../kernel';
import {
  canonicalJson,
  estimateTokens,
  toolDigest,
  type DynamicToolDefinition,
  type DynamicToolSource,
} from '../../tools';
import { bundleOwner } from './m10-bundle-owner';
import type { Kernel } from './types';

/**
 * The MCP and integration tools of the desktop, for a run on a host (L24b §5.20): the bundle has
 * their approved definitions, and `home.mcp.call` makes each call there. The desktop decides, so
 * what the tool may do is not judged here.
 */

const MINUTE = 60_000;
/** The longest time that a server may be given (L15 §2), and what the way there and back takes. */
const CALL_MS = 1_800_000 + 10_000;
/** Runs whose tools are kept in memory. More than that never work at the same time. */
const KEPT = 64;

const Definition = z.looseObject({
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
});
const Given = z.object({
  tools: z.array(
    z.object({ serverId: z.string(), name: z.string(), definition: z.string(), via: z.string() }),
  ),
  accounts: z.array(z.object({ accountId: z.string(), integrationId: z.string() })),
  minutes: z.number(),
});
type Tool = Pick<BundleMcpTool, 'name' | 'definition'> & { serverId: string };
type Accounts = readonly { accountId: string; integrationId: string }[];

/**
 * A tool of an account has the owner that it has where its token travels, so that runs with and
 * without the token can work here at the same time.
 */
function ownerOf(serverId: string, accounts: Accounts) {
  const account = accounts.find(({ accountId }) => accountId === serverId);
  return account
    ? { origin: 'integration' as const, originRef: account.integrationId }
    : { origin: 'mcp' as const, originRef: serverId };
}

function definitionOf(
  { serverId, name, definition }: Tool,
  accounts: Accounts,
  minutes: number,
): DynamicToolDefinition {
  const { title, description, inputSchema } = Definition.parse(JSON.parse(definition));
  return {
    ...{ name, ...ownerOf(serverId, accounts), inputSchema },
    description: [title, description].filter(Boolean).join('\n') || name,
    hash: toolDigest(definition),
    ...{ declared: ['read'], defaults: [], homeCall: true },
    timeoutMs: minutes * MINUTE + CALL_MS,
    tokenEstimate: estimateTokens(definition),
  };
}

/** The registry offers only what has a row, and a bundle can bring a tool that is new here. */
export function writeHomeTools(tx: WriteTx, { tools, guardrails }: RunBundleV1, now: number): void {
  const write = tx.conn.prepare(
    `insert into tool_definitions (name, origin, origin_ref, group_key, description, input_schema,
       classes, taints, deferred_default, timeout_ms, timeout_max_ms, definition_hash,
       token_estimate, updated_at)
     values (@name, @origin, @ref, @origin, @description, @input, '["read"]', 1, 1, @timeout,
       @timeout, @hash, @tokens, @now)
     on conflict (name) do update set origin = excluded.origin, origin_ref = excluded.origin_ref,
       group_key = excluded.group_key, description = excluded.description,
       input_schema = excluded.input_schema, definition_hash = excluded.definition_hash,
       token_estimate = excluded.token_estimate, updated_at = excluded.updated_at
     where tool_definitions.origin <> 'native'`,
  );
  for (const tool of tools.mcpTools) {
    if (tool.via !== 'home') continue;
    const made = definitionOf(tool, tools.accounts, guardrails.limits.attendedMinutes);
    const { changes } = write.run({
      ...{ name: made.name, origin: made.origin, ref: made.originRef, hash: made.hash, now },
      description: made.description.slice(0, 1024),
      input: canonicalJson(made.inputSchema),
      ...{ timeout: made.timeoutMs, tokens: made.tokenEstimate },
    });
    if (!changes) throw new KodaError('tool.name_conflict', { params: { name: made.name } });
  }
}

/** Its own tools for each run, in front of the ones that this host has. */
export function homeToolSource(
  k: Kernel,
  base: DynamicToolSource,
  home: Pick<HostHome, 'mcp'>,
): DynamicToolSource {
  const { conn } = k.db;
  const owner = bundleOwner(conn);
  const given = conn.prepare(
    `select json_extract(l.bundle_json, '$.tools.mcpTools') as tools,
        json_extract(l.bundle_json, '$.tools.accounts') as accounts,
        json_extract(l.bundle_json, iif(r.unattended, '$.guardrails.limits.unattendedMinutes',
          '$.guardrails.limits.attendedMinutes')) as minutes
       from link_runs l join runs r on r.id = l.run_id where l.run_id = ?`,
  );
  type Own = ReadonlyMap<string, { def: DynamicToolDefinition; serverId: string }>;
  const kept = new Map<string, Own>();
  const none: Own = new Map();

  function of(runId: string | undefined) {
    const id = runId === undefined ? undefined : owner(runId);
    if (id === undefined) return none;
    const known = kept.get(id);
    if (known) return known;
    const { tools, accounts, minutes } = given.get(id) as Record<'tools' | 'accounts', string> & {
      minutes: number;
    };
    const found = Given.parse({
      ...{ tools: JSON.parse(tools) as unknown, accounts: JSON.parse(accounts) as unknown },
      minutes,
    });
    const made = new Map(
      found.tools
        .filter(({ via }) => via === 'home')
        .map((tool) => {
          const def = definitionOf(tool, found.accounts, found.minutes);
          return [tool.name, { def, serverId: tool.serverId }];
        }),
    );
    if (kept.size >= KEPT) kept.delete(kept.keys().next().value ?? '');
    kept.set(id, made);
    return made;
  }

  return {
    list(ctx) {
      const own = of(ctx?.runId);
      return [
        ...[...own.values()].map(({ def }) => def),
        ...base.list(ctx).filter(({ name }) => !own.has(name)),
      ];
    },
    lookup: (name, ctx) => of(ctx?.runId).get(name)?.def ?? base.lookup(name, ctx),
    visible: (ctx) => base.visible?.(ctx) ?? ['read'],
    target(def, call) {
      const own = of(call.runId).get(def.name);
      if (!own) return base.target(def, call);
      return { serverId: own.serverId, configHash: def.hash, accountId: null };
    },
    classify: async (def, target, call) =>
      of(call.runId).has(def.name) ? [] : ((await base.classify?.(def, target, call)) ?? []),
    async execute(def, target, call, signal) {
      const own = of(call.runId).get(def.name);
      if (!own) return base.execute(def, target, call, signal);
      const { runId, stepId: callId } = call;
      const asked = { runId, callId, tool: def.name, input: call.args, signal };
      const reply = await home.mcp(asked, own.serverId);
      if (reply.status === 'done') {
        const text = typeof reply.output === 'string' ? reply.output : JSON.stringify(reply.output);
        return { text, ...(reply.isError ? { isError: true } : {}) };
      }
      if (reply.status === 'failed' && isKnownErrorCode(reply.code))
        throw new KodaError(reply.code, reply.params ? { params: reply.params } : {});
      throw new KodaError('core.internal', { detail: 'answer of home.mcp.call' });
    },
  };
}
