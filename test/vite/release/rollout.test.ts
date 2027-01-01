import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { cask, propose } from '../../../scripts/release/cask';
import { rollOut, signAgain } from '../../../scripts/release/rollout';
import { commentOf } from '../../../scripts/release/sign';
import { feedText } from '../../fixtures/updater/feeds';
import { sha256 } from '../../fixtures/release/carried';
import { plainKey } from '../../fixtures/release/key';
import { DAY, published, START } from '../../fixtures/release/published';

const key = plainKey();
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const github = (...versions: string[]) => {
  const hub = published(key, versions);
  folders.push(hub.folder);
  return hub;
};

describe('who gets a version', () => {
  it('L29 AC 23: from 10 to 100 and back to 0, each time with a newer signature and no other file', () => {
    const hub = github('1.2.0');
    let last = 0;
    for (const percentage of [10, 100, 0]) {
      hub.pass(DAY);
      expect(rollOut(hub.input(), '1.2.0', percentage)).toEqual(['stable', 'beta']);
      for (const [tag, channel] of [
        ['v1.2.0', 'stable'],
        ['beta-feed', 'beta'],
      ] as const) {
        const feed = hub.seen(tag, channel, last + 1);
        expect(feed).toMatchObject({ version: '1.2.0', stagingPercentage: percentage });
      }
      const now = hub.seen('v1.2.0', 'stable');
      last = 'refused' in now ? 0 : now.feedSeq;
      expect(last).toBe(hub.input().now / 1_000);
    }
    expect(new Set(hub.changes)).toEqual(
      new Set([
        'create beta-feed',
        ...['v1.2.0', 'beta-feed'].flatMap((tag) => [
          `${tag}/latest-linux.yml`,
          `${tag}/latest-linux.yml.minisig`,
        ]),
      ]),
    );
    expect(hub.release('beta-feed')).toMatchObject({ draft: false, prerelease: true });
  });

  it('L29 AC 23: the rest of the feed stays as it was', () => {
    const hub = github('1.2.0');
    const read = () => parse(hub.releases.read('v1.2.0', 'latest-linux.yml').toString()) as object;
    const before = read();
    hub.pass(DAY);
    rollOut(hub.input(), '1.2.0', 50);
    expect(read()).toEqual({ ...before, stagingPercentage: 50 });
    hub.pass(DAY);
    rollOut(hub.input(), '1.2.0');
    expect(read()).toEqual({ ...before, stagingPercentage: 50 });
  });

  it('L29 §4.2: a beta changes the feed of beta alone, and a newer stable version takes it over', () => {
    const hub = github('1.2.0', '1.3.0-beta.1');
    hub.pass(DAY);
    expect(rollOut(hub.input(), '1.3.0-beta.1', 100)).toEqual(['beta']);
    expect(rollOut(hub.input(), '1.2.0', 100)).toEqual(['stable']);
    expect(hub.seen('beta-feed', 'beta')).toMatchObject({ version: '1.3.0-beta.1' });
    expect(hub.seen('v1.2.0', 'stable')).toMatchObject({ version: '1.2.0' });

    const next = github('1.3.0-beta.1', '1.3.0');
    next.pass(DAY);
    expect(rollOut(next.input(), '1.3.0', 10)).toEqual(['stable', 'beta']);
    expect(next.seen('beta-feed', 'beta')).toMatchObject({ version: '1.3.0' });
  });

  it('L29 AC 23: refuses an older version, a draft, a wrong number and a clock that is behind', () => {
    const hub = github('1.2.0', '1.3.0', '1.4.0');
    hub.release('v1.4.0').draft = true;
    hub.pass(DAY);
    expect(() => rollOut(hub.input(), '1.2.0', 100)).toThrow(
      '1.2.0 is not the newest version of stable: 1.3.0',
    );
    expect(() => rollOut(hub.input(), '1.4.0', 100)).toThrow('1.4.0 is not published');
    for (const wrong of [101, -1, 1.5, Number.NaN])
      expect(() => rollOut(hub.input(), '1.3.0', wrong)).toThrow('no percentage');
    expect(hub.changes).toEqual([]);
    rollOut(hub.input(), '1.3.0', 100);
    hub.pass(-DAY);
    expect(() => rollOut(hub.input(), '1.3.0', 0)).toThrow('Is the clock right?');
  });

  it('L29 §6: signs nothing again that the key did not sign', () => {
    const hub = github('1.2.0');
    const forged = feedText('1.2.0', { 'Koda-1.2.0-x86_64.AppImage': Buffer.from('worse') });
    hub.release('v1.2.0').contents.set('latest-linux.yml', Buffer.from(forged));
    hub.pass(DAY);
    expect(() => rollOut(hub.input(), '1.2.0', 100)).toThrow('has no signature of this key');
    expect(() => signAgain(hub.input())).toThrow('has no signature of this key');
    expect(hub.changes).toEqual([]);
  });

  it('L29 AC 23: the monthly run signs both channels again and changes no byte of a feed', () => {
    const hub = github('1.2.0', '1.3.0-beta.1');
    hub.pass(DAY);
    rollOut(hub.input(), '1.3.0-beta.1', 25);
    const before = ['v1.2.0', 'beta-feed'].map((tag) => hub.releases.read(tag, 'latest-linux.yml'));
    hub.pass(30 * DAY);
    expect(signAgain(hub.input())).toEqual(['v1.2.0', 'beta-feed']);
    expect(
      ['v1.2.0', 'beta-feed'].map((tag) => hub.releases.read(tag, 'latest-linux.yml')),
    ).toEqual(before);
    const newest = START / 1_000 + 31 * 86_400;
    expect(hub.seen('v1.2.0', 'stable', newest)).toMatchObject({ feedSeq: newest });
    expect(hub.seen('beta-feed', 'beta', newest)).toMatchObject({ stagingPercentage: 25 });
  });
});

describe('the cask of Homebrew', () => {
  const line = (name: string) => `${sha256(name)}  ${name}\n`;
  const given = { version: '1.2.0', repository: 'an-owner/a-project' };
  const zips = (mark: string) =>
    ['arm64', 'x64'].map((arch) => line(`Koda-1.2.0-mac-${arch}${mark}.zip`)).join('');

  it('L29 §5.4: names both files with their hashes, and warns about the first start when unsigned', () => {
    const signed = cask({ ...given, sums: zips('') });
    expect(signed).toContain(`sha256 arm:   "${sha256('Koda-1.2.0-mac-arm64.zip')}"`);
    expect(signed).toContain('download/v#{version}/Koda-#{version}-mac-#{arch}.zip"');
    expect(signed).not.toContain('caveats');
    const unsigned = cask({ ...given, sums: zips('-unsigned') });
    expect(unsigned).toContain('mac-#{arch}-unsigned.zip"');
    expect(unsigned).toContain('Open Anyway');
    expect(cask({ ...given, sums: line('Koda-1.2.0-mac-arm64.zip') })).toBeUndefined();
  });

  it('L29 §5.4: comes as a pull request on a branch of its own', () => {
    const calls: string[] = [];
    const bodies: unknown[] = [];
    const url = propose('an-owner/homebrew-koda', '1.2.0', 'the cask', (args, input) => {
      calls.push(
        args
          .slice(1)
          .filter((word) => !word.startsWith('-'))
          .join(' '),
      );
      if (input) bodies.push(JSON.parse(input));
      return Buffer.from(
        JSON.stringify(
          args[1]?.endsWith('/Casks')
            ? [{ name: 'koda.rb', sha: 'old' }]
            : {
                default_branch: 'main',
                object: { sha: 'head' },
                html_url: 'https://pull.invalid/1',
              },
        ),
      );
    });
    expect(url).toBe('https://pull.invalid/1');
    expect(calls.at(-1)).toBe('repos/an-owner/homebrew-koda/pulls');
    expect(bodies).toEqual([
      { ref: 'refs/heads/koda-1.2.0', sha: 'head' },
      expect.objectContaining({ branch: 'koda-1.2.0', sha: 'old' }),
      expect.objectContaining({ head: 'koda-1.2.0', base: 'main' }),
    ]);
  });
});

it('L29 §5.4: a signature is of one name, so the test key can say what it signed', () => {
  const hub = github('1.2.0');
  const bytes = hub.releases.read('v1.2.0', 'latest-linux.yml');
  const signature = hub.releases.read('v1.2.0', 'latest-linux.yml.minisig').toString();
  expect(commentOf(bytes, signature, key.publicKey)).toBe(
    `koda-feed stable 1.2.0 ${START / 1_000}`,
  );
  expect(commentOf(bytes, signature, plainKey().publicKey)).toBeUndefined();
});
