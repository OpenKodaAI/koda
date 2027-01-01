import type { BridgeParams } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import * as z from 'zod';
import type { Box } from './own-windows';
import { signBox } from './placement';
import { SIGN_CHANNELS as CHANNEL, type Surface } from './surface';

type Shown = BridgeParams<'computer.indicator.show'>;

export interface SignDeps {
  open(box: Box): Surface;
  /** The screen in the unit of Electron. Undefined when it left. */
  displayBox(displayId: string): Box | undefined;
  text(key: string, params?: Record<string, string>): string;
  /** The keys that stop, as a person reads them. */
  stopKeys(): string | undefined;
  /** X11 cannot let clicks through and still see the pointer. */
  passesClicks: boolean;
  onStop(): void;
  /** The window went away while the session lives. */
  onLost(): void;
}

/** Sessions that were stopped here. The Core learns it later and may still ask for them. */
const MAX_STOPPED = 64;

/** The sign that says who controls this computer (L23 §5.7). It lives as long as the session. */
export function createSign(deps: SignDeps) {
  let current: { shown: Shown; surface: Surface } | undefined;
  const stopped = new Set<string>();

  const words = ({ agentName, actionKey }: Pick<Shown, 'agentName' | 'actionKey'>) => {
    const keys = deps.stopKeys();
    return {
      title: deps.text('computer.desktop.controlling', { agent: agentName }),
      action: actionKey === null ? '' : deps.text(actionKey),
      stop: deps.text('computer.desktop.stop'),
      hint: keys === undefined ? '' : deps.text('computer.desktop.stop_hint', { keys }),
    };
  };

  function close(): Shown | undefined {
    const was = current;
    current = undefined;
    was?.surface.close();
    return was?.shown;
  }

  return {
    session: (): Shown | undefined => current?.shown,

    async show(shown: Shown): Promise<void> {
      const display = deps.displayBox(shown.displayId);
      if (stopped.has(shown.sessionId) || !display) throw new KodaError('computer.ended');
      if (current?.shown.sessionId === shown.sessionId) {
        current.shown = shown;
        current.surface.place(signBox(display));
        current.surface.send(CHANNEL.text, words(shown));
        return;
      }
      close();
      const surface = deps.open(signBox(display));
      const mine = { shown, surface };
      current = mine;
      const drawn = new Promise<void>((resolve) => surface.on(CHANNEL.drawn, () => resolve()));
      const lost = new Promise<never>((_resolve, reject) =>
        surface.onGone(() => {
          reject(new KodaError('computer.ended'));
          if (current !== mine) return;
          current = undefined;
          // Nobody controls the screen without the sign.
          deps.onLost();
        }),
      );
      lost.catch(() => undefined);
      surface.on(CHANNEL.stop, () => current === mine && deps.onStop());
      if (deps.passesClicks) {
        surface.passClicks(true);
        surface.on(CHANNEL.over, (over) => {
          const parsed = z.boolean().safeParse(over);
          if (parsed.success && current === mine) surface.passClicks(!parsed.data);
        });
      }
      await Promise.race([surface.ready, lost]);
      surface.send(CHANNEL.text, words(mine.shown));
      await Promise.race([drawn, lost]);
      if (current !== mine) throw new KodaError('computer.ended');
      surface.show();
    },

    update(change: BridgeParams<'computer.indicator.update'>): void {
      if (current?.shown.sessionId !== change.sessionId) return;
      current.shown = { ...current.shown, ...change };
      current.surface.send(CHANNEL.text, words(current.shown));
    },

    /** The keys that stop are other ones now, or none (R5206). */
    keysChanged(): void {
      current?.surface.send(CHANNEL.text, words(current.shown));
    },

    /** True when this session had the sign. */
    hide(sessionId: string): boolean {
      if (current?.shown.sessionId !== sessionId) return false;
      close();
      return true;
    },

    /** The stop: the session cannot come back. */
    stop(): void {
      const was = close();
      if (!was) return;
      stopped.add(was.sessionId);
      const [oldest] = stopped;
      if (stopped.size > MAX_STOPPED && oldest !== undefined) stopped.delete(oldest);
    },
  };
}
