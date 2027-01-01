import type { NotificationLog } from './log';
import type { Escalation, NotificationsDeps } from './ports';
import type { PresenceBook } from './presence';
import { isQuiet } from './quiet-hours';

const MINUTE_MS = 60_000;

/**
 * Tells the devices of the person what waits for them when nobody is at the desktop (L25 §5.11).
 * Each wait is told once: the log keeps it over a restart, and `handed` until a device has it.
 */
export function createEscalation(
  deps: NotificationsDeps,
  { push, waiting }: Escalation,
  presence: PresenceBook,
  log: NotificationLog,
) {
  const { db, clock, inbox } = deps;
  /** Item to the start of the wait that was handed over. */
  const handed = new Map<string, number>();
  let cancel: (() => void) | undefined;

  function tell(itemId: string, since: number): void {
    const item = inbox.notice(itemId);
    if (!item?.unread || handed.get(itemId) === since || log.told(itemId, since)) return;
    handed.set(itemId, since);
    const wanted = () =>
      inbox.notice(itemId)?.unread === true &&
      waiting().some((row) => row.itemId === itemId && row.since === since);
    const { titleKey, titleParams, href } = item;
    void push({ itemId, titleKey, titleParams, href }, wanted, (deviceId, delivered) =>
      db.write((tx) => log.tell(tx, itemId, deviceId, delivered, clock.now())),
    ).catch((error: unknown) => deps.logger.warn('no device was told', { itemId, error }));
  }

  function stop(): void {
    cancel?.();
    cancel = undefined;
  }
  /** Looks now, and again each minute while something waits. */
  function check(): void {
    stop();
    const rows = waiting();
    for (const itemId of handed.keys())
      if (!rows.some((row) => row.itemId === itemId)) handed.delete(itemId);
    const { escalateAfterMinutes: after, ...settings } = deps.settings();
    if (rows.length === 0 || after === null) return;
    cancel = clock.setTimer(MINUTE_MS, check);
    const now = clock.now();
    if (presence.active(settings.idleSeconds)) return;
    if (isQuiet(settings.doNotDisturb, now, settings.timezone)) return;
    for (const { itemId, since } of rows) if (now - since >= after * MINUTE_MS) tell(itemId, since);
  }
  return { check, stop };
}
