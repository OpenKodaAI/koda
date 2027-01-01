import type { ServiceCall, Activity, MainToCoreMessage } from '@koda/contracts/host-bridge';
import { isRemotePrincipal, type Principal } from '@koda/contracts/principal';
import type { Hello, SystemInfo } from '@koda/contracts/rpc';
import { KodaError } from '../../kernel';
import type { Lifecycle } from '../lifecycle';
import type { RpcGuards } from '../ports';
import type { KodaRouter } from '../router';
import { BOOT_STABLE_AFTER_MS, type Core, type Kernel } from './types';

export interface CoreParts {
  router: KodaRouter;
  guards: RpcGuards;
  lifecycle: Lifecycle;
  info(): SystemInfo;
  hello(principal: Principal): Hello;
  activity(): Activity;
  /** Main → Core messages owned by a module (kill switch shortcut and tray, L09 §5.16). */
  clientChanged?: Core['recordClient'];
  hostSide: Core['hostSide'];
  hostMessage(message: MainToCoreMessage): boolean;
  crashed(error: unknown): void;
  /** Main → Core calls a module answers (`media.fetchImage`). */
  hostCall(method: ServiceCall, params: unknown): Promise<unknown>;
  /**
   * Module shutdown that is not on the bus (the vault's key, for one). `abandon` (crash tests)
   * stops timers and work without writing, as a dead process would.
   */
  closeModules(mode: 'close' | 'abandon'): void;
  /** The drain's wait for work in flight (L01 §5.5: runs checkpoint within `budgetMs`). */
  drainWork?(budgetMs: number): Promise<void>;
}

/** L01 §5.5: the drain waits for work until the deadline minus this margin. */
export const DRAIN_MARGIN_MS = 3_000;

/**
 * The `Core` object (L01 §4.2, §5.5): readiness and the step-12 stability timer, the drain, the
 * clean close and, for crash tests, `abandon` (no clean-shutdown mark).
 */
export function buildCoreObject(k: Kernel, parts: CoreParts): { core: Core; abandon(): void } {
  const { db, bus, meta, events, clock, logger } = k;
  const { guards, lifecycle } = parts;
  const lock = k.opened.lock;
  let closed = false;
  let cancelStable: (() => void) | undefined;
  const close = (): void => {
    if (closed) return;
    closed = true;
    cancelStable?.();
    lifecycle.close();
    guards.streams.closeAll(new KodaError('core.shutting_down'));
    bus.emit('core.stopping', { reason: 'close' });
    parts.closeModules('close');
    try {
      db.write((tx) => meta.set(tx, 'boot.lastShutdown', 'clean'));
      db.conn.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
      lock.release();
    }
  };
  const core: Core = {
    config: k.config,
    db,
    router: parts.router,
    bus,
    feed: k.feed,
    settings: k.settings,
    ports: k.ports,
    guards,
    lifecycle,
    streams: guards.streams,
    boot: k.facts,
    hostSide: parts.hostSide,
    info: parts.info,
    hello: parts.hello,
    activity: parts.activity,
    hostMessage: parts.hostMessage,
    crashed: parts.crashed,
    hostCall: parts.hostCall,
    markReady() {
      if (closed || cancelStable) return;
      lifecycle.ready();
      cancelStable = clock.setTimer(BOOT_STABLE_AFTER_MS, () => {
        if (closed) return;
        try {
          db.write((tx) => meta.set(tx, 'boot.stable', true));
        } catch (error) {
          logger.error('boot.stable not recorded', { error });
        }
      });
    },
    recordClient(change, client) {
      if (closed) return;
      parts.clientChanged?.(change, client);
      // A phone that pairs is a stranger, and strangers can come without an end. What it does that
      // matters has an event of its own: `remote.pairing_claimed`, `remote.device_paired` (R4790).
      if (client.principal === 'pairing') return;
      try {
        db.write((tx) =>
          events.append(tx, {
            name: `client.${change}`,
            principal: client.principal,
            audit: isRemotePrincipal(client.principal),
            payload: { clientId: client.clientId, principal: client.principal, kind: client.kind },
          }),
        );
      } catch (error) {
        logger.warn(`client.${change} not recorded`, { clientId: client.clientId, error });
      }
    },
    async drain(reason, deadlineMs) {
      if (closed) return;
      if (lifecycle.drain()) {
        logger.info('core draining', { reason, deadlineMs });
        try {
          db.write((tx) =>
            events.append(tx, { name: 'core.stopping', principal: 'system', payload: { reason } }),
          );
        } catch (error) {
          logger.error('core.stopping not recorded', { error });
        }
        guards.streams.closeAll(new KodaError('core.shutting_down'));
        // M3 (L06 row 32, V): runs in flight are interrupted and given until the deadline
        // minus 3 s to checkpoint; child process groups are terminated by `close` below.
        try {
          await parts.drainWork?.(Math.max(0, deadlineMs - DRAIN_MARGIN_MS));
        } catch (error) {
          logger.error('runs not drained', { error });
        }
      }
      close();
    },
    close,
  };
  const abandon = (): void => {
    if (closed) return;
    closed = true;
    cancelStable?.();
    guards.streams.closeAll();
    // A dead process has no timers left: module timers stop, but nothing is written.
    bus.emit('core.stopping', { reason: 'abandoned' });
    parts.closeModules('abandon');
    db.close();
    lock.release();
  };
  return { core, abandon };
}
