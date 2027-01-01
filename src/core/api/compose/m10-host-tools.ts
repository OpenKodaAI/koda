import * as z from 'zod';
import { RunBundleV1Schema, type RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { WriteTx } from '../../db';
import type { CancelTimer } from '../../kernel';
import {
  dropSpareServers,
  placeServer,
  placeTools,
  type LaunchManager,
  type McpLauncherDeps,
} from '../../mcp';
import { KEPT_AFTER_MS, type Secrets } from '../../secrets';
import type { DynamicToolContext, DynamicToolSource } from '../../tools';
import { bundleOwner, serversAtWork } from './m10-bundle-owner';
import type { Kernel } from './types';

/**
 * The MCP servers of a run on the Core of a host, and which of its tools a run sees (L15 §5.15,
 * L24b §5.15). Several runs can have several bundles at the same time, so the rows are those of the
 * newest bundle and each run sees only the names of its own.
 */

/** Rows of the servers and of their approved tools. It names the servers that must start again. */
export function writeServers(
  k: Pick<Kernel, 'db' | 'clock' | 'events' | 'feed' | 'domainBus'>,
  locks: McpLauncherDeps['locks'],
  tx: WriteTx,
  { mcpServers, mcpTools }: RunBundleV1['tools'],
): string[] {
  const mine = new Set([...serversAtWork(tx.conn), ...mcpServers.map(({ id }) => id)]);
  const old = new Set(dropSpareServers({ ...k, locks }, tx, mine));
  for (const server of mcpServers) {
    for (const id of placeServer({ ...k, locks }, tx, server)) old.add(id);
    const tools = mcpTools.filter((tool) => tool.via === 'host' && tool.serverId === server.id);
    if (placeTools(tx, server.id, tools, k.clock.now())) old.add(server.id);
  }
  return [...old];
}

const Given = RunBundleV1Schema.shape.tools
  .pick({ names: true, mcpTools: true, env: true })
  .strip();
const Servers = z.array(z.string());
/** Runs whose bundle is kept in memory. More than that never work at the same time. */
const KEPT = 64;

interface GivenTools {
  names: ReadonlySet<string>;
  dynamic: ReadonlySet<string>;
  env: RunBundleV1['tools']['env'];
}
const NOTHING: GivenTools = { names: new Set(), dynamic: new Set(), env: [] };

export function toolsOfRuns(k: Pick<Kernel, 'db' | 'clock'>) {
  const known = new Map<string, GivenTools>();
  const owner = bundleOwner(k.db.conn);
  const bundled = k.db.conn
    .prepare("select json_extract(bundle_json, '$.tools') from link_runs where run_id = ?")
    .pluck();
  const serversOf = k.db.conn.prepare(
    `select (select json_group_array(json_extract(s.value, '$.id'))
                 from json_each(l.bundle_json, '$.tools.mcpServers') s) as servers,
              r.status = 'cancelled' as cancelled
         from runs r join link_runs l on l.run_id = ? where r.id = ?`,
  );
  const waiting = new Map<string, CancelTimer>();

  function of(runId: string): GivenTools {
    const id = owner(runId);
    if (id === undefined) return NOTHING;
    const before = known.get(id);
    if (before) return before;
    const { names, mcpTools, env } = Given.parse(JSON.parse(String(bundled.get(id))));
    const all = new Set(names);
    const dynamic = new Set([...names, ...mcpTools.map(({ name }) => name)]);
    if (known.size >= KEPT) known.delete(known.keys().next().value ?? '');
    const found = { names: all, dynamic, env };
    known.set(id, found);
    return found;
  }

  return {
    has: (name: string, runId: string) => of(runId).names.has(name),

    /** What a person wrote for this host (L24b §5.5), for the shell of the run and nothing else. */
    env(runId: string, store: Pick<Secrets['store'], 'resolve'>): Record<string, string> {
      return Object.fromEntries(
        of(runId).env.map((entry) => [
          entry.key,
          'value' in entry ? entry.value : store.resolve(entry.ref as SecretRef),
        ]),
      );
    },

    /** The rows are of the newest bundle, so another run may not see them all. */
    given(source: DynamicToolSource): DynamicToolSource {
      const open = (name: string, ctx: DynamicToolContext | undefined) =>
        ctx?.runId === undefined || of(ctx.runId).dynamic.has(name);
      return {
        ...source,
        list: (ctx) => source.list(ctx).filter(({ name }) => open(name, ctx)),
        lookup: (name, ctx) => (open(name, ctx) ? source.lookup(name, ctx) : undefined),
      };
    },

    /**
     * A server works for the runs that name it. The next message of a conversation finds it still
     * there. One of a stopped run ends at once (L24b AC 93).
     */
    finished(runId: string, launcher: Pick<LaunchManager, 'invalidate'>): void {
      const row = serversOf.get(owner(runId) ?? null, runId) as
        { servers: string; cancelled: number } | undefined;
      for (const id of row ? Servers.parse(JSON.parse(row.servers)) : []) {
        waiting.get(id)?.();
        const stop = () => {
          waiting.delete(id);
          if (!serversAtWork(k.db.conn).includes(id))
            void launcher.invalidate(id).catch(() => undefined);
        };
        if (row?.cancelled) stop();
        else waiting.set(id, k.clock.setTimer(KEPT_AFTER_MS, stop));
      }
    },
    close(): void {
      for (const cancel of waiting.values()) cancel();
      waiting.clear();
    },
  };
}
export type ToolsOfRuns = ReturnType<typeof toolsOfRuns>;
