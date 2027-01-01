import { KodaError } from '../../kernel';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import type { HostlinkServices } from '../link';
import type { SessionControls, TakenItem, TakenView } from './ports';

/**
 * A session of this host in the hands of the person at the desktop (L23 §5.8, §5.11): the pictures
 * go out, and the inputs and the end of the take-over come in. Nothing of it is stored or logged.
 */

/** The desktop is one viewer, however many windows it shows the picture in. */
const DESKTOP = 'desktop';
type Services = Required<NonNullable<HostlinkServices['computer']>>;
interface Chunk {
  jpeg: Uint8Array<ArrayBuffer>;
  final: boolean;
  width: number;
  height: number;
  seq: number;
}
const asksOf = ({ dialog, fileRefused }: Partial<TakenItem>) => ({
  dialog: dialog ?? null,
  fileRefused: fileRefused ?? false,
});
type Shown =
  | { type: 'items'; items: (Chunk | ReturnType<typeof asksOf>)[]; cursor: number }
  | { type: 'heartbeat'; at: string }
  | { type: 'end'; reason: 'completed' };

export function createHostScreen(deps: {
  view: TakenView;
  sessions: SessionControls;
  /** Resolves when all that was sent has arrived. False: the link is gone, or it stands still. */
  arrived(): Promise<boolean>;
}): Services {
  const { view, sessions } = deps;

  async function* pictures(watching: ReturnType<TakenView['open']>): AsyncGenerator<Shown> {
    let seq = 0;
    let told = asksOf({});
    try {
      for await (const event of watching) {
        if (event.type !== 'items') {
          yield event;
          if (event.type === 'end') return;
          continue;
        }
        const [picture] = event.items;
        if (!picture) continue;
        const asks = asksOf(picture);
        if (asks.dialog?.id !== told.dialog?.id || asks.fileRefused !== told.fileRefused) {
          told = asks;
          yield { type: 'items' as const, items: [asks], cursor: seq };
        }
        if (!picture.jpeg) continue;
        const bytes = Buffer.from(picture.jpeg, 'base64');
        const { widthPx: width, heightPx: height } = picture;
        seq += 1;
        for (let at = 0; at < bytes.length; at += LINK_LIMITS.chunkBytes) {
          const jpeg = new Uint8Array(bytes.subarray(at, at + LINK_LIMITS.chunkBytes));
          const final = at + jpeg.byteLength >= bytes.length;
          const items = [{ jpeg, final, width, height, seq }];
          yield { type: 'items' as const, items, cursor: seq };
        }
        // One picture is on its way at a time. The browser makes the next one after this, so a
        // slow link gets fewer and the other calls of the link go on.
        if (!(await deps.arrived())) return;
      }
    } finally {
      await watching.return(undefined);
    }
  }

  return {
    // Refused at once for a session that nobody took over.
    screencast: ({ sessionId }, { signal }) =>
      pictures(view.open(sessionId, DESKTOP, signal ?? new AbortController().signal)),
    async input({ sessionId, inputId, event }) {
      await view.input(sessionId, DESKTOP, inputId, event);
      return { ok: true };
    },
    /** A state, so a repeat after a lost answer changes nothing. */
    async control({ sessionId, action }) {
      const state = sessions.get(sessionId)?.state;
      if (state === undefined) throw new KodaError('computer.not_found');
      if (action === 'stop') await sessions.end(sessionId, 'stopped_by_user');
      if (action === 'done' && state === 'taken_over')
        await sessions.takeOverDone(sessionId, 'local-desktop');
      if (action === 'resume' && state === 'paused')
        await sessions.resume(sessionId, 'local-desktop');
      return { ok: true };
    },
  };
}
