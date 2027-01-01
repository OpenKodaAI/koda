/**
 * Changes who gets a version, and signs feeds again (L29 §4.2, §5.7). It touches the feeds and their
 * signatures and nothing else. The stable feeds are files of the newest stable release. The beta
 * feeds are in `beta-feed`, a pre-release that stays, and hold every version, stable ones too (R5453).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareVersions } from '../../src/main/updates/version.ts';
import type { Channel } from '../../src/main/updates/names.ts';
import { readParts, staged } from './feeds.ts';
import type { Release, Releases } from './github.ts';
import { channelOf, isFeed, versionOf } from './names.ts';
import { feedComment, secondsOf } from './seal.ts';
import { commentOf, signed, type Signer } from './sign.ts';

export const BETA_FEED = 'beta-feed';
const BETA_NOTES = `This holds the update feeds of the beta channel. It has nothing to install and it stays here:
an installed Koda that gets beta versions asks this address. Do not delete it.`;

export interface Rollout {
  releases: Releases;
  sign: Signer;
  publicKey: string;
  now: number;
}
interface Published extends Release {
  version: string;
}

function published(releases: Releases): Published[] {
  return releases
    .list()
    .filter(({ tag, draft }) => !draft && /^v\d/.test(tag))
    .map((release) => ({ ...release, version: versionOf(release.tag) }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

interface Signed {
  text: string;
  version: string;
  seq: number;
}

/** A feed that this key did not sign is nothing to sign again. */
function readSigned({ releases, publicKey }: Rollout, tag: string, name: string): Signed {
  const bytes = releases.read(tag, name);
  const comment = commentOf(bytes, releases.read(tag, `${name}.minisig`).toString(), publicKey);
  const [, version, seq] = /^koda-feed (?:stable|beta) (\S+) (\d+)$/.exec(comment ?? '') ?? [];
  const text = bytes.toString();
  if (!version || readParts(text).version !== version)
    throw new Error(`${name} of ${tag} has no signature of this key. Nothing was changed.`);
  return { text, version, seq: Number(seq) };
}

function write(
  input: Rollout,
  place: { tag: string; channel: Channel; feeds: ReadonlyMap<string, Signed> },
) {
  const { tag, channel, feeds } = place;
  const seq = secondsOf(input.now);
  const folder = mkdtempSync(join(tmpdir(), 'koda-rollout-'));
  try {
    const files: Record<string, string> = {};
    const there = input.releases.list().find((release) => release.tag === tag)?.files ?? [];
    for (const [name, { text, version }] of feeds) {
      // An installed Koda refuses a feed that is older than the one it has seen.
      if (there.includes(name) && readSigned(input, tag, name).seq >= seq)
        throw new Error(`${name} of ${tag} was signed at ${seq} or later. Is the clock right?`);
      const file = join(folder, name);
      writeFileSync(file, text);
      files[name] = text;
      files[`${name}.minisig`] = signed(
        ...([input.sign, input.publicKey, file, feedComment(channel, version, seq)] as const),
      );
    }
    input.releases.replace(tag, files);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const feedsOf = (input: Rollout, { tag, files }: Release) =>
  new Map(files.filter(isFeed).map((name) => [name, readSigned(input, tag, name)]));

/** The feeds of a version for this part of the installations. Without a number they keep theirs. */
export function rollOut(input: Rollout, version: string, percentage?: number): string[] {
  const all = published(input.releases);
  const release = all.find((one) => one.version === version);
  if (!release) throw new Error(`${version} is not published`);
  const newest = (channel: Channel) =>
    all.find((one) => channel === 'beta' || channelOf(one.version) === 'stable');
  const channels = (['stable', 'beta'] as const).filter(
    (channel) => newest(channel)?.version === version,
  );
  const own = channelOf(version);
  if (!channels.includes(own))
    throw new Error(`${version} is not the newest version of ${own}: ${newest(own)?.version}`);
  // The feeds of a release stay with it, so a beta takes them from there too.
  const feeds = feedsOf(input, release);
  if (feeds.size === 0) throw new Error(`${release.tag} has no feed`);
  if (percentage !== undefined)
    for (const [name, feed] of feeds)
      feeds.set(name, { ...feed, text: staged(feed.text, percentage) });
  if (channels.includes('beta')) {
    if (!input.releases.list().some(({ tag }) => tag === BETA_FEED))
      input.releases.create({
        ...{ tag: BETA_FEED, title: 'Update feeds of the beta channel', notes: BETA_NOTES },
        ...{ draft: false, prerelease: true, files: [] },
      });
    write(input, { tag: BETA_FEED, channel: 'beta', feeds });
  }
  // Also for a beta: the next change starts from here.
  write(input, { tag: release.tag, channel: own, feeds });
  return channels;
}

/** Once a month: the same feeds with a new date, so that nobody can serve an old one for long. */
export function signAgain(input: Rollout): string[] {
  const stable = published(input.releases).find(({ version }) => channelOf(version) === 'stable');
  const beta = input.releases.list().find(({ tag, draft }) => tag === BETA_FEED && !draft);
  const places = [
    ...(stable ? [{ release: stable, channel: 'stable' as const }] : []),
    ...(beta ? [{ release: beta, channel: 'beta' as const }] : []),
  ].map(({ release, channel }) => ({
    ...{ tag: release.tag, channel },
    feeds: feedsOf(input, release),
  }));
  for (const place of places) write(input, place);
  return places.map(({ tag }) => tag);
}
