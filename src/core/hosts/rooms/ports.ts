import type { ROOM_SCOPES } from '@koda/contracts/link/hostlink-devices';
import type { ChangeFeed, Db, KernelMeta, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { Remote } from '../../remote';
import type { CoreLinks } from '../link/ports';
import type { HostRows } from '../registry';

/** The devices that may answer a host while this computer is away (L24b §5.18.1, ADR 0194). */

export type RoomScope = (typeof ROOM_SCOPES)[number];

export interface RoomsDeps {
  db: Db;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  feed: ChangeFeed;
  rows: Pick<HostRows, 'find' | 'get' | 'all'>;
  cores: Pick<CoreLinks, 'current'>;
  /** `remote.relay.url`. Null: this computer uses no relay, so no host has a room there. */
  relayUrl(): string | null;
  /** Remote access of this computer, which has the table of devices and the pairings. */
  remote(): Pick<Remote, 'pairing' | 'devices'>;
}
export type { WriteTx };
