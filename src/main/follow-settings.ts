import type { KodaClient } from '@koda/contracts/rpc';
import type { MainClock } from './crash-history';

/** A Core that answers with errors is asked again after so long. */
const AGAIN_MS = 5_000;

type Client = Pick<KodaClient, 'settings' | 'feed'>;
export type Workspace = Awaited<ReturnType<Client['settings']['all']>>['workspace'];

/**
 * Tells the settings, now and on each change, until `signal`. It uses the two calls that main's own
 * client may make (L01 §5.9): `settings.all` and `feed.changes`.
 */
export async function followSettings(
  client: Client,
  clock: MainClock,
  signal: AbortSignal,
  tell: (workspace: Workspace) => void,
): Promise<void> {
  const read = async () => {
    const { workspace } = await client.settings.all({});
    if (!signal.aborted) tell(workspace);
  };
  // A place that the feed has not reached: it answers with the place where it is.
  let after = Number.MAX_SAFE_INTEGER;
  while (!signal.aborted) {
    let moved = false;
    try {
      const frames = await client.feed.changes({ after, topics: ['settings'] }, { signal });
      for await (const frame of frames) {
        if (frame.type === 'heartbeat' || frame.type === 'end') continue;
        after = cursorOf(frame);
        await read();
        moved = frame.type !== 'items';
        if (moved) break;
      }
    } catch {
      // The port is gone, or the Core has no answer. The next port has its own follower.
    }
    if (!moved) await pause(clock, signal);
  }
}

const cursorOf = (frame: { head: number } | { cursor: number } | { resumeAfter: number }) =>
  'head' in frame ? frame.head : 'cursor' in frame ? frame.cursor : frame.resumeAfter;

const pause = (clock: MainClock, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const cancel = clock.setTimer(AGAIN_MS, resolve);
    signal.addEventListener('abort', () => (cancel(), resolve()), { once: true });
  });
