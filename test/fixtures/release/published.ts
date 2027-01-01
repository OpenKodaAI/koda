import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFeed } from '../../../src/main/updates/feed';
import type { Channel } from '../../../src/main/updates/names';
import { feedComment } from '../../../scripts/release/seal';
import { feedText } from '../updater/feeds';
import { fakeGitHub } from './github';
import type { TestKey } from './key';

export const DAY = 86_400_000;
/** When every version of the fixture was signed. */
export const START = Date.parse('2027-01-15T10:00:00Z');

/** A repository on GitHub that published these versions for Linux, and a clock that only the test moves. */
export function published(key: TestKey, versions: readonly string[]) {
  const hub = fakeGitHub();
  const folder = mkdtempSync(join(tmpdir(), 'koda-rollout-test-'));
  for (const version of versions) {
    const beta = version.includes('-');
    const app = { [`Koda-${version}-x86_64.AppImage`]: Buffer.from(version) };
    const feed = join(folder, 'latest-linux.yml');
    writeFileSync(feed, feedText(version, app, { stagingPercentage: 10 }));
    const comment = feedComment(beta ? 'beta' : 'stable', version, START / 1_000);
    writeFileSync(`${feed}.minisig`, key.sign(feed, comment));
    const sums = join(folder, 'SHA256SUMS');
    writeFileSync(sums, 'the list');
    hub.releases.create({
      ...{ tag: `v${version}`, title: '', notes: '', draft: true, prerelease: beta },
      files: [feed, `${feed}.minisig`, sums],
    });
    hub.publish(`v${version}`);
  }
  hub.changes.length = 0;
  let now = START;
  return {
    ...{ ...hub, folder },
    input: () => ({
      ...{ releases: hub.releases, sign: key.sign, publicKey: key.publicKey, now },
    }),
    pass: (ms: number) => {
      now += ms;
    },
    /** What an installed Koda reads in this channel. */
    seen: (tag: string, channel: Channel, highest = 0) =>
      readFeed({
        bytes: hub.releases.read(tag, 'latest-linux.yml'),
        signature: hub.releases.read(tag, 'latest-linux.yml.minisig').toString(),
        ...{ publicKey: key.publicKey, channel, system: { platform: 'linux', arch: 'x64' } },
        ...{ mode: 'install', highest },
      }),
  };
}
