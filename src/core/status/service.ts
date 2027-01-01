import type { StatusSnapshotEntity, StatusWatchItem } from '@koda/contracts/entities/status';
import { isRemotePrincipal, type Principal } from '@koda/contracts/principal';
import type { TodayUsage } from '@koda/contracts/entities/usage';
import type { ChangeFeed } from '../db';
import {
  KodaError,
  type CancelTimer,
  type DomainBus,
  type EventBus,
  type KernelEvents,
  type Logger,
} from '../kernel';
import { change, changedFields } from './changes';
import {
  clientStates,
  type Focus,
  type Viewer,
  type Visibility,
  type VisibleProject,
} from './clients';
import { createDayRollover } from './day';
import { createMailbox } from './mailbox';
import type { FocusedCode, StatusStream } from './ports';
import type { Sampler } from './sampler';
import { assembleSnapshot, forPrincipal, type SnapshotSources } from './snapshot';

/**
 * The status stream (L22 §3.2, §5.7): `status.snapshot`, `status.watch`, `setFocus` and
 * `setVisibility`. Changes are recomputed at most once per 250 ms for everyone (4 patches/s per
 * client), a hidden client gets at most one patch per 5 s except `needsYou` and `guardrails`
 * (within 250 ms). At most 16 streams, 8 per principal, and remote principals together at most 12,
 * so a paired device can never take the desktop's last slots (adv-m3 renderer #12). Latest value
 * wins for a slow reader. While anyone watches, a timer at the next local midnight rolls "today"
 * over on an idle Core (adv-m3 renderer #10).
 *
 * Idle Core: the feed and usage handlers exist only while a stream is open, no timer runs without
 * a pending change, and nothing is sampled without a visible window.
 */

export const STATUS_COALESCE_MS = 250;
export const HIDDEN_PATCH_MS = 5_000;
export const MAX_SUBSCRIBERS = 16;
export const MAX_PER_PRINCIPAL = 8;
/** Slots only this computer's windows (and the tray) can take. */
export const LOCAL_RESERVED = 4;
const TODAY_MAX_AGE_MS = 1_000;

const URGENT: readonly (keyof StatusSnapshotEntity)[] = ['needsYou', 'guardrails'];

export type { Focus } from './clients';

interface Sub {
  clientId: string;
  principal: Principal;
  push(item: StatusWatchItem): void;
  sent: StatusSnapshotEntity | null;
  seq: number;
  /** When a non-urgent change last reached this client while it was hidden. */
  hiddenSentAt: number;
}

export interface StatusDeps extends SnapshotSources {
  visibleProject?: VisibleProject | undefined;
  code?: FocusedCode | undefined;
  metrics?: Pick<Sampler, 'current' | 'sampledAt' | 'setMode'> | undefined;
  feed: ChangeFeed;
  bus: EventBus<KernelEvents>;
  domainBus: DomainBus;
  logger: Logger;
  /** The local day changed while someone watched (compose appends the `usage` feed row). */
  onDayChanged?: () => void;
}

export interface Status extends StatusStream {
  /** `status.snapshot` for a principal. */
  view(principal: Principal, focus?: Focus): StatusSnapshotEntity;
  /** A value without an event of its own is another one now (the sampler). */
  changed(): void;
  /** `status.watch`: `full` first, then patches; ends when `signal` aborts. */
  watch(options: {
    clientId: string;
    principal: Principal;
    focus?: Focus | undefined;
    visible: boolean;
    focused: boolean;
    signal: AbortSignal;
  }): AsyncGenerator<StatusWatchItem>;
  setFocus(clientId: string, focus: Focus, principal: Principal): void;
  setVisibility(
    clientId: string,
    principal: Principal,
    state: { visible: boolean; focused: boolean; detail?: 'memory' | null | undefined },
  ): void;
  subscribers(): number;
  stop(): void;
}

export function createStatus(deps: StatusDeps): Status {
  const { clock, code } = deps;
  const subs = new Set<Sub>();
  const clients = clientStates({
    visibleProject: deps.visibleProject,
    code,
    onMode: deps.metrics && ((mode) => deps.metrics?.setMode(mode)),
  });
  let offHandlers: (() => void)[] = [];
  let timer: CancelTimer | undefined;
  /** The 5 s flush of a hidden client's held changes; separate so a new change is not blocked. */
  let heldTimer: CancelTimer | undefined;
  let lastDispatchAt = Number.NEGATIVE_INFINITY;
  let usageDirty = true;
  let cached: { at: number; value: TodayUsage } | undefined;
  let internal = 0;

  // `usage.today` at most once per second (L22 §8), and at once after `usage.recorded`.
  const sources: SnapshotSources = {
    ...deps,
    today: {
      today() {
        const now = clock.now();
        if (offHandlers.length > 0 && cached && !usageDirty && now - cached.at < TODAY_MAX_AGE_MS) {
          return cached.value;
        }
        usageDirty = false;
        cached = { at: now, value: deps.today.today() };
        return cached.value;
      },
    },
  };
  const day = createDayRollover({
    clock,
    logger: deps.logger,
    today: deps.today,
    onDayChanged() {
      usageDirty = true;
      deps.onDayChanged?.();
    },
    wake() {
      // A coalescing timer armed before sleep can also be overdue.
      timer?.();
      timer = undefined;
      dirty();
    },
  });
  const base = () => assembleSnapshot(sources);

  /** What this client may see, with the branch and checks of its own focus (R4416). */
  function viewOf(
    snapshot: StatusSnapshotEntity,
    principal: Principal,
    worktreeId: string | null,
  ): StatusSnapshotEntity {
    const view = forPrincipal(snapshot, principal);
    const focused = worktreeId === null ? null : (code?.worktree(worktreeId) ?? null);
    return focused ? { ...view, ...focused } : view;
  }

  function dispatch(): void {
    timer?.();
    timer = undefined;
    heldTimer?.();
    heldTimer = undefined;
    if (subs.size === 0) return;
    const now = clock.now();
    lastDispatchAt = now;
    day.roll();
    const snapshot = base();
    let heldUntil: number | null = null;
    for (const sub of subs) {
      const view = viewOf(snapshot, sub.principal, clients.worktree(sub));
      if (!sub.sent) {
        sub.sent = view;
        sub.push({ seq: ++sub.seq, full: view });
        continue;
      }
      const sent = sub.sent;
      const changed = changedFields(view, sent);
      if (changed.length === 0) continue;
      let send = changed;
      if (!clients.visible(sub)) {
        const due = sub.hiddenSentAt + HIDDEN_PATCH_MS;
        if (now < due) {
          send = changed.filter((key) => URGENT.includes(key));
          if (send.length < changed.length) heldUntil = Math.min(heldUntil ?? due, due);
        } else {
          sub.hiddenSentAt = now;
        }
      }
      if (send.length === 0) continue;
      const { item, holds } = change(view, sent, send);
      sub.sent = holds;
      sub.push({ seq: ++sub.seq, ...item });
    }
    if (heldUntil !== null) heldTimer = clock.setTimer(Math.max(0, heldUntil - now), dispatch);
  }

  /** A change happened: recompute now when the 250 ms window is open, else when it closes. */
  function dirty(): void {
    if (subs.size === 0 || timer) return;
    const wait = lastDispatchAt + STATUS_COALESCE_MS - clock.now();
    if (wait <= 0) {
      try {
        dispatch();
      } catch (error) {
        deps.logger.warn('status dispatch failed', { error });
      }
    } else {
      timer = clock.setTimer(wait, () => {
        try {
          dispatch();
        } catch (error) {
          deps.logger.warn('status dispatch failed', { error });
        }
      });
    }
  }

  function attach(): void {
    day.start();
    offHandlers = [
      // Every module that changes a source (runs, approvals, inbox, kill switch) appends to the
      // feed in the same transaction.
      deps.bus.on('feed.appended', dirty),
      ...(deps.terminals ? [deps.terminals.onPortsChanged(dirty)] : []),
      ...(code ? [code.onChanged(dirty)] : []),
      deps.bus.on('power.resumed', () => day.check()),
      deps.domainBus.on('sync_job.changed', dirty),
      deps.domainBus.on('usage.recorded', () => {
        usageDirty = true;
        dirty();
      }),
    ];
  }

  function admit(principal: Principal): void {
    const all = [...subs];
    const own = all.filter((s) => s.principal === principal).length;
    const remote = all.filter((s) => isRemotePrincipal(s.principal)).length;
    const full =
      own >= MAX_PER_PRINCIPAL ||
      all.length >= MAX_SUBSCRIBERS ||
      (isRemotePrincipal(principal) && remote >= MAX_SUBSCRIBERS - LOCAL_RESERVED);
    if (full) throw new KodaError('status.too_many_subscribers');
  }

  function open(sub: Sub, input?: Visibility & { focus?: Focus | undefined }): () => void {
    admit(sub.principal);
    const release = clients.watch(sub, input);
    if (subs.size === 0) attach();
    subs.add(sub);
    try {
      dispatch();
    } catch (error) {
      close();
      throw error;
    }
    return close;
    function close() {
      if (!subs.delete(sub)) return;
      release();
      if (subs.size > 0) return;
      day.stop();
      for (const off of offHandlers) off();
      offHandlers = [];
      timer?.();
      timer = undefined;
      heldTimer?.();
      heldTimer = undefined;
      cached = undefined;
      usageDirty = true;
    }
  }

  return {
    snapshot: () => base(),
    view: (principal, focus) => viewOf(base(), principal, focus ? clients.worktreeOf(focus) : null),
    changed: dirty,
    subscribe(onItem) {
      internal += 1;
      const clientId = `internal:${internal}`;
      const sub: Sub = {
        clientId,
        principal: 'local-desktop',
        push: onItem,
        sent: null,
        seq: 0,
        hiddenSentAt: Number.NEGATIVE_INFINITY,
      };
      const close = open(sub);
      return { unsubscribe: close };
    },
    async *watch(options) {
      if (options.signal.aborted) return;
      const mailbox = createMailbox(clock);
      const close = open(
        {
          clientId: options.clientId,
          principal: options.principal,
          push: mailbox.push,
          sent: null,
          seq: 0,
          hiddenSentAt: clock.now(),
        },
        options,
      );
      try {
        yield* mailbox.items(options.signal);
      } finally {
        close();
      }
    },
    setFocus(clientId, focus, principal) {
      const viewer: Viewer = { clientId, principal };
      const before = clients.worktree(viewer);
      clients.focus(viewer, focus);
      if (clients.worktree(viewer) !== before) dirty();
    },
    setVisibility(clientId, principal, next) {
      if (clients.visibility({ clientId, principal }, next)) dirty();
    },
    subscribers: () => subs.size,
    stop() {
      day.stop();
      for (const off of offHandlers) off();
      offHandlers = [];
      timer?.();
      timer = undefined;
      heldTimer?.();
      heldTimer = undefined;
      clients.close();
      subs.clear();
    },
  };
}
