import type { BundleMcpTool } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { definition } from './definition';
import { available, placeIndex } from './projection';
import { accept, entries, namespace, readServer, save, type Observed } from './records';

/**
 * The approved tools of a server that a desktop sends to a host (L24b §5.20). The host counts the
 * hash of each definition by itself, and offers the tool only while its own server says the same.
 * True when what was approved is something else than before.
 */
export function placeTools(
  tx: WriteTx,
  serverId: string,
  tools: readonly Pick<BundleMcpTool, 'name' | 'definition' | 'raised'>[],
  now: number,
): boolean {
  const server = readServer(tx, serverId);
  const target = namespace(server, () => null);
  const known = new Map(entries(tx, serverId, target).map((row) => [row.tool.name, row]));
  const next: Observed[] = [];
  for (const { name, definition: text, raised } of tools) {
    const made = definition(parsed(text), target, raised);
    // Its own server is asked for the same bytes later, so another spelling would never match.
    if (made.json !== text || made.name !== name) refused();
    const before = known.get(made.tool.name);
    const same = before?.approvedHash === made.hash && before.raised.join() === [...raised].join();
    // What the server here said since then still counts.
    if (!same)
      next.push(
        accept({
          ...{ ...made, raised: [...raised], enabled: true, state: 'pending', seenAt: now },
          ...{ approved: null, approvedHash: null, rejectedHash: null },
        }),
      );
  }
  save(tx, serverId, next);
  const offered = entries(tx, serverId, target).filter((row) => available(row, 'index'));
  const timeout = server.call_timeout_ms;
  placeIndex(
    tx,
    { id: serverId, integration_id: null },
    new Map(offered.map((row) => [row.name, { row, timeout }])),
    now,
  );
  return next.length > 0;
}

function refused(): never {
  throw new KodaError('rpc.invalid_input', { params: { field: 'mcpTools' } });
}
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return refused();
  }
}

/** The definition of each tool that a person approved and left on, as it is stored. */
export function carryTools(db: { conn: WriteTx['conn'] }, serverId: string) {
  const server = readServer(db, serverId);
  if (server.integration_account_id !== null) return [];
  return entries(
    db,
    serverId,
    namespace(server, () => null),
  )
    .filter((row) => available(row, 'model'))
    .map(({ name, json, raised }) => ({ name, definition: json, raised }));
}
