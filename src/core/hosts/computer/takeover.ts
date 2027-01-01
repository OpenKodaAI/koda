import { createHash } from 'node:crypto';
import type { PageDialog, TakeoverInput } from '@koda/contracts/entities/computer';
import { isKodaError, KodaError, type Clock, type Logger } from '../../kernel';
import type { CoreLinks, CoreSession } from '../link/ports';
import { pictureJoiner } from './pictures';

/**
 * The page of a browser on a host while the person has it (L23 §5.11). The pictures come over the
 * link and stay in memory until the next one. The inputs go the other way. Neither is stored,
 * logged or mirrored.
 */

/** Until the link is there again, or a host that sent something else is asked once more. */
const AGAIN_MS = 1_000;
const REFUSED_MS = 10_000;
/** So many inputs on their way at once. The pointer then skips places, and nothing else is lost. */
const ON_ITS_WAY = 16;

const NOTHING: { dialog: null; fileRefused: boolean } = { dialog: null, fileRefused: false };

export interface HostPicture {
  jpeg: string;
  n: number;
  at: number;
  widthPx: number;
  heightPx: number;
}

/** What the page there asks. Its texts are those of the page, and the host passes them on. */
export interface HostAsks {
  dialog: PageDialog | null;
  fileRefused: boolean;
}

export interface HostPage {
  frame(): HostPicture | null;
  asks(): HostAsks;
  taken(): void;
  send(event: TakeoverInput, inputId: string): Promise<void>;
  stop(): void;
}

/** The link takes 16 characters at least, and a client may send 8. */
const nameOf = (sessionId: string, inputId: string) =>
  createHash('sha256').update(`${sessionId}\n${inputId}`).digest('hex');

export function createHostPages(deps: {
  clock: Clock;
  logger: Pick<Logger, 'debug' | 'warn'>;
  cores: Pick<CoreLinks, 'current'>;
}) {
  const { clock, logger } = deps;

  return (session: { id: string; hostId: string }, changed: () => void): HostPage => {
    const { id: sessionId, hostId } = session;
    const stop = new AbortController();
    let picture: HostPicture | null = null;
    let asks: HostAsks = NOTHING;
    let n = 0;
    let onWay = 0;
    let cancel: () => void = () => undefined;

    const later = (ms: number) =>
      new Promise<void>((resolve) => {
        cancel = clock.setTimer(ms, resolve);
        stop.signal.addEventListener('abort', () => resolve(), { once: true });
      });

    function hears(next: HostAsks) {
      if (next.dialog?.id === asks.dialog?.id && next.fileRefused === asks.fileRefused) return;
      asks = next;
      changed();
    }

    /** Resolves when there is nothing more to see over this link, with the time until the next try. */
    async function look(link: CoreSession): Promise<number> {
      const signal = AbortSignal.any([stop.signal, link.signal]);
      const join = pictureJoiner();
      const shown = await link.call.hostlink.computer.screencast({ sessionId }, { signal });
      // The host says it again when a question is still open.
      hears(NOTHING);
      for await (const frame of shown) {
        if (stop.signal.aborted) return 0;
        if (frame.type === 'end') return AGAIN_MS;
        if (frame.type !== 'items') continue;
        for (const piece of frame.items) {
          if ('dialog' in piece) {
            hears(piece);
            continue;
          }
          const whole = join(piece);
          if (whole === undefined) continue;
          if (whole === 'refused') {
            logger.warn('computer.host_picture_refused', { hostId, computerSessionId: sessionId });
            return REFUSED_MS;
          }
          n += 1;
          // One that no window took is replaced, so a slow window never holds the link.
          picture = {
            jpeg: Buffer.from(whole.jpeg).toString('base64'),
            ...{ n, at: clock.now(), widthPx: whole.width, heightPx: whole.height },
          };
          changed();
        }
      }
      return AGAIN_MS;
    }

    async function follow() {
      while (!stop.signal.aborted) {
        const link = deps.cores.current(hostId);
        const wait = link
          ? await look(link).catch((error: unknown) => {
              const code = isKodaError(error) ? error.code : 'core.internal';
              logger.debug('computer.host_view_lost', { hostId, code });
              return AGAIN_MS;
            })
          : AGAIN_MS;
        if (!stop.signal.aborted) await later(wait);
      }
    }
    void follow();

    return {
      frame: () => picture,
      asks: () => asks,
      taken: () => undefined,
      send(event, inputId) {
        const link = deps.cores.current(hostId);
        if (!link) return Promise.reject(new KodaError('host.offline', { params: { hostId } }));
        if (onWay >= ON_ITS_WAY && event.kind === 'mouse' && event.type === 'move')
          return Promise.resolve();
        onWay += 1;
        // The link keeps their order. Waiting for each answer would add its way to every key.
        link.call.hostlink.computer
          .input({ sessionId, inputId: nameOf(sessionId, inputId), event })
          .catch((error: unknown) => {
            const code = isKodaError(error) ? error.code : 'core.internal';
            logger.debug('computer.takeover_input_lost', { computerSessionId: sessionId, code });
          })
          .finally(() => (onWay -= 1));
        return Promise.resolve();
      },
      stop() {
        stop.abort();
        cancel();
        picture = null;
      },
    };
  };
}
