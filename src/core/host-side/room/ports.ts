import type { Principal } from '@koda/contracts/principal';
import type { Db, KernelMeta } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { Remote } from '../../remote';
import type { HostlinkServices } from '../link';
import type { HostVault } from '../vault';

/** The room of a host at the relay of its user (L24b §5.18.1, ADR 0194). */

export type RoomServices = Required<NonNullable<HostlinkServices['deviceRoom']>>;
export type RoomList = Parameters<RoomServices['set']>[0];

export interface HostRoomDeps {
  db: Db;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  vault: Pick<HostVault, 'own' | 'state'>;
  /** The desktop of this host, which alone says who is let in. */
  desktop: Principal;
  /** Remote access of this Core. It is built later and serves this room and no other place. */
  remote(): Pick<Remote, 'pairing' | 'devices' | 'followSettings' | 'place' | 'room' | 'status'>;
}
