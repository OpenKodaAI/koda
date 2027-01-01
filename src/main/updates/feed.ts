import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import * as z from 'zod';
import { AppVersionSchema } from '@koda/contracts/entities/release';
import { verifyMinisign } from './minisign';
import { fileNames, type Channel, type System } from './names';

export const FEED_MAX_BYTES = 256 * 1024;
export const SIGNATURE_MAX_BYTES = 4 * 1024;
/** L29 §5.5: the project signs the newest feed again every month. */
export const STALE_AFTER_MS = 45 * 24 * 60 * 60 * 1_000;

const FileSchema = z.object({
  /** electron-builder calls it `url`. It is the name of a file of the release. */
  url: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/),
  sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  size: z.int().min(1).max(2_000_000_000),
});
const FeedSchema = z.object({
  version: AppVersionSchema,
  files: z.array(FileSchema).min(1).max(64),
  stagingPercentage: z.number().min(0).max(100).default(100),
});
export type FeedFile = z.infer<typeof FileSchema>;

export interface Feed {
  version: string;
  /** The one for this system and processor. */
  file: FeedFile;
  /** Of the hundred groups of installations, so many get this version. */
  stagingPercentage: number;
  /** The second in which it was signed. It only grows within a channel. */
  feedSeq: number;
}

const COMMENT = /^koda-feed (stable|beta) (\S{1,64}) ([1-9]\d{0,11})$/;

export interface FeedCheck {
  bytes: Uint8Array;
  signature: string;
  publicKey: string;
  channel: Channel;
  system: System;
  mode: 'install' | 'notify';
  /** The highest `feedSeq` that was accepted in this channel. */
  highest: number;
}

/**
 * The feed in exactly these bytes, or why it is not one (L29 §5.5): the signature first, then what
 * it signs, and only then the content. The text of the reason is for the log.
 */
export function readFeed(check: FeedCheck): Feed | { refused: string } {
  const { bytes, publicKey, channel } = check;
  const digest = createHash('blake2b512').update(bytes).digest();
  const comment = verifyMinisign(digest, check.signature, publicKey);
  if (comment === undefined) return { refused: 'signature' };
  const [, signedChannel, version, seq] = COMMENT.exec(comment) ?? [];
  if (!version || !seq) return { refused: 'comment' };
  if (signedChannel !== channel) return { refused: 'channel' };
  const feedSeq = Number(seq);
  if (feedSeq < check.highest) return { refused: 'older than an accepted feed' };
  let raw: unknown;
  try {
    // An alias can make a small file large, and a feed has none.
    raw = parse(Buffer.from(bytes).toString('utf8'), { maxAliasCount: 0 });
  } catch {
    return { refused: 'no YAML' };
  }
  const feed = FeedSchema.safeParse(raw);
  if (!feed.success) return { refused: 'content' };
  if (feed.data.version !== version) return { refused: 'version' };
  if (channel === 'stable' && version.includes('-')) return { refused: 'a beta in stable' };
  const names = fileNames(check.system, version, check.mode);
  const file = feed.data.files.find(({ url }) => names.includes(url));
  if (!file) return { refused: 'no file for this system' };
  return { version, file, stagingPercentage: feed.data.stagingPercentage, feedSeq };
}
