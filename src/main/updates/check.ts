import { KodaError } from '@koda/contracts/errors';
import type { UpdatableBuild } from './build';
import { FEED_MAX_BYTES, readFeed, SIGNATURE_MAX_BYTES, type Feed } from './feed';
import { fetchSmall, HttpStatus, TooLarge, type Open } from './fetch';
import type { UpdateMemory } from './memory';
import { feedUrl, type Channel } from './names';

/** Below the 45 s that the Core waits for main, so that the person hears the reason. */
export const CHECK_MS = 40_000;

/**
 * One check: one request for the feed and one for its signature (L29 §5.5). Undefined when there is no
 * feed yet. Everything after this works with this feed and nothing asks for it again.
 */
export async function fetchFeed(
  deps: { open: Open; log(message: string): void; memory: UpdateMemory },
  build: UpdatableBuild,
  page: string,
  channel: Channel,
  signal: AbortSignal,
): Promise<Feed | undefined> {
  const { open, log, memory } = deps;
  const { manifest, mode, publicKey } = build;
  const system = { platform: manifest.platform, arch: manifest.arch };
  const url = feedUrl(page, channel, system);
  const [feed, signature] = await Promise.allSettled([
    fetchSmall(open, url, FEED_MAX_BYTES, signal),
    fetchSmall(open, `${url}.minisig`, SIGNATURE_MAX_BYTES, signal),
  ]);
  if (feed.status === 'rejected') {
    const error: unknown = feed.reason;
    if (error instanceof HttpStatus && error.status === 404) {
      log(`there is no ${channel} feed`);
      return undefined;
    }
    throw failure(error, log);
  }
  if (signature.status === 'rejected') {
    const error: unknown = signature.reason;
    if (error instanceof HttpStatus && error.status === 404) return refuse('no signature', log);
    throw failure(error, log);
  }
  const read = readFeed({
    ...{ bytes: feed.value, signature: signature.value.toString('utf8'), publicKey },
    ...{ channel, system, mode, highest: memory.highest(channel) },
  });
  if ('refused' in read) return refuse(read.refused, log);
  await memory.accepted(channel, read.feedSeq);
  return read;
}

function refuse(reason: string, log: (message: string) => void): never {
  log(`feed refused: ${reason}`);
  throw new KodaError('update.verify_failed');
}

function failure(error: unknown, log: (message: string) => void): KodaError {
  if (error instanceof TooLarge) refuse('too large', log);
  log(error instanceof HttpStatus ? `feed: ${error.message}` : 'feed: no answer');
  return new KodaError('update.network');
}
