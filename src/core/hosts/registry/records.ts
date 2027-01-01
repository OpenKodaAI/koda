import { HostIdSchema } from '@koda/contracts/entities/automation-runs';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../../db';
import { publishEvent } from '../../db';
import { inBackground, type Clock, type IdGenerator, type Logger } from '../../kernel';
import type { HostRecord } from '../record';
import type { Hop, LinkNote, LinkRecords } from '../ssh';
import { recordOf, type HostRows, type HostSettings, type RowPatch } from './rows';

/** The rows of hosts as the links read and write them (L24b §4.1, §5.2). */

export interface RecordDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  rows: HostRows;
  logger?: Pick<Logger, 'warn'>;
}

export function hostChanged(deps: Pick<RecordDeps, 'feed'>, tx: WriteTx, id: string): void {
  deps.feed.append(tx, [{ topic: 'hosts', entityId: id, op: 'upsert' }]);
}

function tell(deps: EventPublisher, tx: WriteTx, id: string, note: LinkNote): void {
  const hostId = HostIdSchema.parse(id);
  const entity = { entityKind: 'host', entityId: hostId };
  switch (note.type) {
    case 'host.status_changed': {
      const { from, to } = note;
      return publishEvent(deps, tx, note.type, 'system', { hostId, from, to }, entity);
    }
    case 'host.disconnected':
      return publishEvent(deps, tx, note.type, 'system', { hostId, reason: note.reason }, entity);
    case 'host.needs_user':
      return publishEvent(deps, tx, note.type, 'system', { hostId, reason: note.reason }, entity);
    case 'host.connected':
    case 'host.key_mismatch':
      return publishEvent(deps, tx, note.type, 'system', { hostId }, entity);
  }
}

/** A row that Koda makes itself has the defaults of the table. */
export const DEFAULTS: Omit<HostSettings, 'name'> = {
  address: null,
  port: 22,
  username: null,
  auth: 'agent',
  key_path: null,
  jump_host_id: null,
  transport: 'ssh2',
  ssh_config_alias: null,
  default_dir: null,
  concurrency: 2,
  env: [],
  mode: 'agentless',
  agent_forwarding: false,
  keep_connected: false,
};

type FindHop = (hop: Hop, before: string | null) => HostRecord | undefined;

/** `findHop` gives the hidden row of a hop only when there is one. */
export function createLinkRecords(deps: RecordDeps): LinkRecords & { findHop: FindHop } {
  const { db, rows, clock } = deps;

  const findHop: FindHop = ({ host, port, user }, before) => {
    const row = rows
      .all()
      .find(
        (one) =>
          one.hidden &&
          one.ssh_config_alias === host &&
          one.port === (port ?? 22) &&
          one.username === (user ?? null) &&
          one.jump_host_id === before,
      );
    return row && recordOf(row);
  };

  return {
    get(id) {
      const row = rows.find(id);
      return row?.kind === 'ssh' ? recordOf(row) : undefined;
    },
    save(id, patch, notes) {
      const now = clock.now();
      const values: RowPatch = {
        ...(patch.linkBlock === undefined ? {} : { link_block: patch.linkBlock }),
        ...(patch.lastError === undefined ? {} : { last_error: patch.lastError }),
        ...(patch.lastSeenAt === undefined ? {} : { last_seen_at: patch.lastSeenAt }),
        ...(patch.platform === undefined ? {} : { platform: patch.platform }),
        ...(patch.hostKey === undefined
          ? {}
          : {
              host_key_alg: patch.hostKey.alg,
              host_key_sha256: patch.hostKey.sha256,
              host_key_confirmed_at: now,
            }),
      };
      // The link itself is what counts while the Core runs. The row is what a restart must know, and
      // a link that does not notice its own end because of it would never come back (R5769).
      inBackground(deps.logger, 'the state of a link', () =>
        db.write((tx) => {
          if (Object.keys(values).length > 0) rows.update(tx, id, values);
          for (const note of notes) tell(deps, tx, id, note);
          hostChanged(deps, tx, id);
        }),
      );
    },
    findHop,
    hop(hop, before) {
      const known = findHop(hop, before);
      if (known) return known;
      const id = deps.ids.next('hst');
      db.write((tx) => {
        rows.insert(tx, id, {
          ...DEFAULTS,
          name: rows.freeName(hop.host),
          ssh_config_alias: hop.host,
          port: hop.port ?? 22,
          username: hop.user ?? null,
          jump_host_id: before,
          hidden: true,
        });
        publishEvent(deps, tx, 'host.created', 'system', { hostId: id });
        hostChanged(deps, tx, id);
      });
      return recordOf(rows.get(id));
    },
  };
}
