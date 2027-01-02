import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { feedName } from '../../../src/main/updates/names';
import { openKeychain } from '../../../scripts/release/keychain';
import { main } from '../../../scripts/release/main';
import { byArea, page } from '../../../scripts/release/notes';
import { seal } from '../../../scripts/release/seal';
import { hasGpgv } from '../../fixtures/release/carried';
import { hasMinisign, minisignKey, plainKey } from '../../fixtures/release/key';
import { outside, releaseRun } from '../../fixtures/release/release';
import { readWorkflow, runWorkflow } from '../../fixtures/release/workflow';

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const made = () => {
  const folder = mkdtempSync(join(tmpdir(), 'koda-after-'));
  folders.push(folder);
  return folder;
};
const NOW = Date.parse('2027-01-15T10:00:00Z');

describe.skipIf(!hasGpgv || process.platform === 'win32')(
  'after a person published the draft',
  () => {
    it('L29 AC 12, 23: the feeds get a new date, beta gets them too, and the relay comes from the release', async () => {
      const key = plainKey();
      const base = { version: '1.2.0', key, now: NOW };
      const { github } = await releaseRun({ ...base, work: made() });
      github.publish('v1.2.0');
      github.changes.length = 0;
      const [work, checkout] = [made(), made()];
      writeFileSync(
        join(checkout, 'package.json'),
        JSON.stringify({
          version: '1.2.0',
          repository: { url: 'git+https://github.com/an-owner/a-project.git' },
        }),
      );
      const said: string[] = [];
      const relays: string[][] = [];
      const run = (event: string, inputs: Record<string, string>, now: number) =>
        runWorkflow(readWorkflow('rollout.yml'), {
          ...{ work, checkout },
          contexts: {
            github: {
              token: 'x',
              event_name: event,
              ref_name: 'v1.2.0',
              repository_owner: 'an-owner',
            },
            secrets: { RELEASE_SIGNING_KEY: key.secret, HOMEBREW_TAP_TOKEN: '' },
            ...{ vars: { KODA_RELEASE_PUBLIC_KEY: key.publicKey }, inputs },
          },
          step(call) {
            if (call.line.startsWith('docker/build-push-action@')) {
              relays.push(call.step.with['tags']?.trim().split('\n') ?? []);
              expect(readdirSync(join(call.root, 'out/relay')).sort()).toEqual([
                ...['Dockerfile', 'koda-relay.mjs'],
              ]);
            }
            const words = /scripts\/release\/index\.ts (.+)$/.exec(call.line)?.[1];
            if (words)
              return main(words.split(' '), outside(call, { ...base, work, github, said, now }));
          },
        });
      const results = await run('release', {}, NOW + 86_400_000);
      expect(
        globSync('failed-*', { cwd: work }).map((name) => readFileSync(join(work, name), 'utf8')),
      ).toEqual([]);
      expect(Object.values(results).map(({ result }) => result)).toEqual(
        Object.keys(results).map(() => 'success'),
      );
      expect(github.changes).toContain('create beta-feed');
      expect(github.release('beta-feed').contents.has('latest-mac.yml')).toBe(true);
      expect(relays).toEqual([
        ['ghcr.io/an-owner/koda-relay:1.2.0', 'ghcr.io/an-owner/koda-relay:stable'],
      ]);
      expect(said).toContain('No cask: there is no HOMEBREW_TAP_TOKEN, or this is a beta version');

      const halted = await run(
        'workflow_dispatch',
        { version: '1.2.0', percentage: '0' },
        NOW + 2e8,
      );
      expect(halted['feeds']?.result).toBe('success');
      expect(halted['relay-image']?.result).toBe('skipped');
      for (const system of [{ platform: 'darwin', arch: 'x64' } as const])
        expect(github.releases.read('v1.2.0', feedName(system)).toString()).toContain(
          'stagingPercentage: 0',
        );
      expect((await run('schedule', {}, NOW + 3e8))['feeds']?.result).toBe('success');
      expect(said.at(-1)).toBe('signed again: v1.2.0, beta-feed');

      // Somebody changed the archive after it was signed.
      github.release('v1.2.0').contents.set('koda-relay-1.2.0.tgz', Buffer.from('another'));
      expect((await run('release', {}, NOW + 4e8))['relay-image']?.result).toBe('failure');
    }, 60_000);
  },
);

describe('the keychain of a signed Mac build', () => {
  const env = { MAC_CERT_P12_BASE64: 'eA==', MAC_CERT_PASSWORD: 'open sesame' };
  const found = (count: number) =>
    Array.from({ length: count }, (_, at) => {
      const hash = String(at + 1).repeat(40);
      return `  ${at + 1}) ${hash} "Developer ID Application: Somebody (TEAM)"\n`;
    }).join('');

  it('L29 §5.4: neither password is an argument, and the certificate is gone afterwards', () => {
    const calls: { args: readonly string[]; input: string | undefined }[] = [];
    const RUNNER_TEMP = made();
    const identity = openKeychain({ ...env, RUNNER_TEMP }, 'of the keychain', (args, input) => {
      calls.push({ args, input });
      return args[0] === 'find-identity' ? found(1) : '    "/Users/x/login.keychain-db"\n';
    });
    expect(identity.KODA_SIGN_IDENTITY).toBe('1'.repeat(40));
    const words = calls.flatMap(({ args }) => args).join('\n');
    for (const secret of ['open sesame', 'of the keychain']) expect(words).not.toContain(secret);
    expect(calls[0]?.input).toContain('-P "open sesame" -T /usr/bin/codesign');
    // The keychains that were there stay in the list.
    expect(words).toContain('/Users/x/login.keychain-db');
    const [folder = ''] = readdirSync(RUNNER_TEMP);
    expect(readdirSync(join(RUNNER_TEMP, folder))).toEqual([]);
  });

  it('L29 §5.4: no certificate, two of them or a password with a quote stops the build', () => {
    const open = (more: object, count: number) => () =>
      openKeychain({ ...env, RUNNER_TEMP: made(), ...more }, 'k', (args) =>
        args[0] === 'find-identity' ? found(count) : '',
      );
    expect(open({}, 0)).toThrow('needs one');
    expect(open({}, 2)).toThrow('needs one');
    for (const wrong of ['a"b', 'a\\b', 'a\nb'])
      expect(open({ MAC_CERT_PASSWORD: wrong }, 1)).toThrow('MAC_CERT_PASSWORD has a quote');
    expect(open({ MAC_CERT_PASSWORD: '' }, 1)).toThrow('MAC_CERT_PASSWORD is not set');
  });
});

describe('the page of a release', () => {
  const summary = {
    version: '1.0.0',
    packages: [{ target: 'linux-x64' as const, shipped: true, preview: false, signed: true }],
  };
  const given = { summary, publicKey: 'RWkey', attested: false, repository: 'an-owner/a-project' };
  it('L29 §5.7: groups by the area before the colon and leaves merges out', () => {
    expect(
      byArea(['Merge branch x', 'ci: b', 'core/api, ui: two areas', 'core: a', 'TEMPORARY: x']),
    ).toBe('### ci\n\n- b\n\n### core\n\n- a\n\n### other\n\n- core/api, ui: two areas');
  });
  it('L29 §5.7: says that it is the first one, and refuses a release without a change', () => {
    expect(page({ ...given, subjects: undefined })).toContain('This is the first release.');
    expect(() => page({ ...given, subjects: ['Merge branch x'] })).toThrow('Nothing changed');
  });
  it('L29 §5.7: names a statement of GitHub only when there is one', () => {
    expect(page({ ...given, subjects: ['a: b'] })).not.toContain('attestation');
    expect(page({ ...given, subjects: ['a: b'], attested: true })).toContain(
      'gh attestation verify',
    );
  });
});

it.skipIf(!hasMinisign)(
  'L29 §5.4: the program minisign signs with a key that has a password, and says nothing about it',
  () => {
    const key = minisignKey('a password');
    const folder = join(made(), 'release');
    // `seal` reads the version from the summary beside the folder.
    const file = join(folder, 'SHA256SUMS');
    writeFileSync(`${folder}.json`, JSON.stringify({ version: '1.2.0', packages: [] }));
    mkdirSync(folder);
    writeFileSync(file, 'a list');
    expect(seal(folder, { ...key, now: NOW })).toEqual(['SHA256SUMS']);
    expect(readFileSync(`${file}.minisig`, 'utf8')).toContain(
      'trusted comment: koda 1.2.0 all SHA256SUMS',
    );
    const wrong = { ...key, publicKey: plainKey().publicKey };
    expect(() => seal(folder, { ...wrong, now: NOW })).toThrow('is no pair with');
  },
  // The key of minisign costs much memory and time on purpose, and this opens it several times.
  60_000,
);
