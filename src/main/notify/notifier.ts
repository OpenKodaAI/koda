import type { BridgeParams } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import type { MainClock } from '../crash-history';
import type { MainStrings } from '../strings';
import { noticeText } from './texts';

export interface Drawing {
  show(): void;
  close(): void;
}

/** Electron's `Notification`, as far as this file uses it. */
export interface NotificationSurface {
  supported(): boolean;
  create(
    options: { title: string; body: string; silent: boolean },
    on: { show(): void; failed(): void; click(): void },
  ): Drawing;
}

/** Longer than this and the system cuts it anyway, each one somewhere else (L25 §5.9). */
export const TITLE_MAX = 64;
export const BODY_MAX = 140;
/** Not every system says whether it showed a notification. Silence this long is a yes. */
export const ANSWER_MS = 2_000;
/** Notifications that can still be taken back. Older ones stay with the system. */
export const KEPT = 100;

function cut(text: string, max: number): string {
  const letters = [...text];
  return letters.length > max ? `${letters.slice(0, max - 1).join('')}…` : text;
}

/** OS notifications (L25 §5.9): one per id, translated here, gone when the Core withdraws it. */
export function createNotifier(deps: {
  surface: NotificationSurface;
  clock: MainClock;
  strings: MainStrings;
  /** Focuses or opens the window at a route. */
  open(route: string): void;
  clicked(id: string): void;
}) {
  const drawn = new Map<string, Drawing>();

  function withdraw(id: string): void {
    drawn.get(id)?.close();
    drawn.delete(id);
  }

  function keep(id: string, drawing: Drawing): void {
    drawn.set(id, drawing);
    const oldest = drawn.keys().next().value;
    if (drawn.size > KEPT && oldest !== undefined) drawn.delete(oldest);
  }

  return {
    /** Rejects with `core.no_host` / `os-denied` when the system refuses (R4263). */
    show(notice: BridgeParams<'notify.show'>): Promise<void> {
      const { surface, strings } = deps;
      const denied = () => new KodaError('core.no_host', { detail: 'os-denied' });
      if (!surface.supported()) return Promise.reject(denied());
      const body =
        notice.bodyText ??
        (notice.bodyKey === undefined
          ? undefined
          : noticeText(strings, notice.bodyKey, notice.bodyParams));
      withdraw(notice.id);
      return new Promise((resolve, reject) => {
        let answered = false;
        const answer = (settle: () => void) => () => {
          if (answered) return;
          answered = true;
          cancel();
          settle();
        };
        const shown = answer(resolve);
        const cancel = deps.clock.setTimer(ANSWER_MS, shown);
        const drawing = surface.create(
          {
            title: cut(
              noticeText(strings, notice.titleKey, notice.titleParams) ?? 'Koda',
              TITLE_MAX,
            ),
            body: cut(body ?? '', BODY_MAX),
            silent: notice.silent,
          },
          {
            show: shown,
            failed: answer(() => {
              if (drawn.get(notice.id) === drawing) drawn.delete(notice.id);
              reject(denied());
            }),
            click() {
              withdraw(notice.id);
              deps.open(notice.href);
              deps.clicked(notice.id);
            },
          },
        );
        // Kept by reference: a collected notification no longer answers a click.
        keep(notice.id, drawing);
        drawing.show();
      });
    },
    withdraw,
  };
}
