import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIdGenerator, FakeClock } from '../../kernel';
import { createHostInstaller } from './installer';
import type { HostBuilds, InstallStep } from './ports';
import {
  fakeBuilds,
  file,
  folderHost,
  smallBundle,
  type FolderHostOptions,
} from '../../../../test/fixtures/folder-host';

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const VERSION = '1.2.3';

/** The scripts of a POSIX host. Windows has no `/bin/sh` to run them with. */
const onPosix = describe.skipIf(process.platform === 'win32');

let home: string;
let tools: string;
const signal = new AbortController().signal;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "koda host's ")));
  tools = realpathSync(mkdtempSync(join(tmpdir(), 'koda-tools-')));
  // No host of these tests reaches a network: its curl says so.
  program('curl', 'exit 7');
});
afterEach(() => {
  chmodSync(home, 0o700);
  rmSync(home, { recursive: true, force: true });
  rmSync(tools, { recursive: true, force: true });
});

function program(name: string, body: string) {
  writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}
const ids = createIdGenerator(new FakeClock());
const host = (more: Partial<FolderHostOptions> = {}) =>
  folderHost({
    home,
    namespace: NS,
    path: [tools, '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter),
    ...more,
  });
const installer = (builds: HostBuilds) => createHostInstaller({ builds, ids });
const at = (...path: string[]) => join(home, '.koda', ...path);
const core = (version = VERSION) => at('core', version);
const mark = (version = VERSION) => readFileSync(join(core(version), '.complete'), 'utf8').trim();
const names = () => (existsSync(at('core')) ? readdirSync(at('core')) : []);
const pinOf = (builds: HostBuilds) => builds.manifest.coreBundles['linux-x64']?.sha256;

async function install(
  builds: HostBuilds,
  on = host(),
  onStep?: (step: InstallStep, pct: number | null) => void,
) {
  return installer(builds).ensureCore(on, VERSION, { signal, ...(onStep ? { onStep } : {}) });
}

onPosix('a Core on a host (L24b §5.13)', () => {
  it('is unpacked under its own name with its mark, closed to everyone else', async () => {
    const steps: string[] = [];
    const builds = fakeBuilds(smallBundle());
    await expect(
      install(builds, host(), (step, pct) => steps.push(pct === null ? step : `${step} ${pct}`)),
    ).resolves.toEqual({ reused: false });
    expect(steps).toEqual([
      ...['inspect', 'download', 'upload 0', 'upload 100', 'verify', 'unpack', 'place'],
    ]);
    expect(names()).toEqual([VERSION]);
    expect(mark()).toBe(pinOf(builds));
    for (const folder of [at(), at('core'), core()])
      expect(lstatSync(folder).mode & 0o777).toBe(0o700);
  });

  it('comes from the release itself when the host can fetch it', async () => {
    const bundle = smallBundle();
    const builds = fakeBuilds(bundle);
    writeFileSync(join(tools, 'bundle'), bundle);
    program('curl', `cp "${tools}/bundle" "$(echo "$*" | sed 's/.*-o \\([^ ]*\\) .*/\\1/')"`);
    await install(builds);
    expect(mark()).toBe(pinOf(builds));
    expect(builds.downloads).toEqual([]);
  });

  it('L24b AC 27: goes through this computer when the host got something else', async () => {
    const builds = fakeBuilds(smallBundle());
    program('curl', `echo portal > "$(echo "$*" | sed 's/.*-o \\([^ ]*\\) .*/\\1/')"`);
    await install(builds);
    expect(mark()).toBe(pinOf(builds));
    expect(builds.downloads).toHaveLength(1);
  });

  it('L24b AC 27: refuses a bundle with one flipped byte and unpacks nothing', async () => {
    const bundle = smallBundle();
    const served = Buffer.from(bundle);
    served.writeUInt8(served.readUInt8(served.length - 9) ^ 1, served.length - 9);
    const on = host();
    await expect(install(fakeBuilds(bundle, { served }), on)).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'download', reason: 'mismatch' } },
    });
    expect(on.scripts.join()).not.toContain('tar -xof');
    // A second look on the host itself: the file was right when it left this computer.
    const damaged = host();
    const { upload } = damaged;
    damaged.upload = async (path, body, options) => {
      await upload(path, body, options);
      writeFileSync(path, served);
    };
    await expect(install(fakeBuilds(bundle), damaged)).rejects.toMatchObject({
      messageRef: { params: { step: 'verify', reason: 'mismatch' } },
    });
    expect(damaged.scripts.join()).not.toContain('tar -xof');
    expect(names().filter((name) => !name.endsWith('.part'))).toEqual([]);
  });

  it.each([
    ['short', smallBundle().subarray(0, -1)],
    ['long', Buffer.concat([smallBundle(), Buffer.from('x')])],
  ])('L24b AC 27: refuses a bundle that is one byte too %s', async (_, served) => {
    await expect(install(fakeBuilds(smallBundle(), { served }))).rejects.toMatchObject({
      messageRef: { params: { step: 'download', reason: 'mismatch' } },
    });
  });
});

onPosix('the signed track (L24b AC 27)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const id = Buffer.from('koda-rel');
  const key = Buffer.concat([
    Buffer.from('Ed'),
    id,
    publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
  ]).toString('base64');
  const bundle = smallBundle();
  const sums = (hash: string) => `${hash}  koda-core-${VERSION}-linux-x64.tar.gz\n`;
  const right = sums(createHash('sha256').update(bundle).digest('hex'));
  const signed = (text: string) => {
    const own = sign(null, createHash('blake2b512').update(text).digest(), privateKey);
    const comment = Buffer.from('koda');
    return [
      'untrusted comment: release',
      Buffer.concat([Buffer.from('ED'), id, own]).toString('base64'),
      'trusted comment: koda',
      sign(null, Buffer.concat([own, comment]), privateKey).toString('base64'),
      '',
    ].join('\n');
  };
  const builds = (files: Record<string, string>) =>
    fakeBuilds(bundle, { releasePublicKey: key, files });

  it('installs a bundle that the signed list names', async () => {
    const files = { 'SHA256SUMS-core': right, 'SHA256SUMS-core.minisig': signed(right) };
    await expect(install(builds(files))).resolves.toEqual({ reused: false });
  });

  it.each([
    ['a signature of another list', right, signed(sums('0'.repeat(64)))],
    ['a signed list without this bundle', sums('0'.repeat(64)), signed(sums('0'.repeat(64)))],
    ['an empty signature', right, ''],
  ])('refuses %s before anything is sent', async (_, list, signature) => {
    const on = host();
    const files = { 'SHA256SUMS-core': list, 'SHA256SUMS-core.minisig': signature };
    await expect(install(builds(files), on)).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'signature' } },
    });
    expect(on.scripts).toHaveLength(1);
    expect(names()).toEqual([]);
  });

  it('never installs without the list of the release', async () => {
    await expect(install(builds({}))).rejects.toMatchObject({ code: 'net.unreachable' });
    expect(names()).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('L24b AC 100: the files of a version', () => {
  it('are used again by a second namespace without a download', async () => {
    const builds = fakeBuilds(smallBundle());
    await install(builds);
    const again = fakeBuilds(smallBundle());
    const second = host({ namespace: OTHER });
    await expect(install(again, second)).resolves.toEqual({ reused: true });
    expect(again.downloads).toEqual([]);
    expect(second.scripts).toHaveLength(1);
  });

  it.each([
    ['no mark', () => rmSync(join(core(), '.complete'))],
    ['the mark of another build', () => writeFileSync(join(core(), '.complete'), 'a'.repeat(64))],
    ['half a mark', () => writeFileSync(join(core(), '.complete'), mark().slice(0, 40) + '\n')],
    ['a link as its mark', () => linked('.complete')],
  ])('are unpacked again when the version has %s', async (_, damage) => {
    const builds = fakeBuilds(smallBundle());
    await install(builds);
    writeFileSync(join(core(), 'app/core-cli.js'), 'changed');
    damage();
    await expect(
      installer(builds).startCore(host(), VERSION, { signal, loopback: false }),
    ).rejects.toMatchObject({
      messageRef: { params: { step: 'start', reason: 'incomplete' } },
    });
    expect(existsSync(join(home, 'started'))).toBe(false);
    await expect(install(builds)).resolves.toEqual({ reused: false });
    expect(readFileSync(join(core(), 'app/core-cli.js'), 'utf8')).toBe('export {};\n');
    expect(mark()).toBe(pinOf(builds));
    expect(names()).toEqual([VERSION]);
    await installer(builds).startCore(host(), VERSION, { signal, loopback: false });
    expect(readFileSync(join(home, 'started'), 'utf8').split('\n')).toEqual([
      ...['serve', '--data-dir', at('n', NS, 'data')],
      ...['--socket', at('n', NS, 'run/core.sock'), '--detach', ''],
    ]);
  });

  it('start with a port when the socket cannot be reached', async () => {
    const builds = fakeBuilds(smallBundle());
    await install(builds);
    await installer(builds).startCore(host(), VERSION, { signal, loopback: true });
    expect(readFileSync(join(home, 'started'), 'utf8').split('\n').slice(-3)).toEqual([
      ...['--loopback', '--detach', ''],
    ]);
  });

  it('never follow a link to a folder of somebody else', async () => {
    const outside = join(home, 'work');
    mkdirSync(outside);
    writeFileSync(join(outside, 'notes.txt'), 'mine');
    mkdirSync(at('core'), { recursive: true });
    symlinkSync(outside, core());
    await install(fakeBuilds(smallBundle()));
    expect(lstatSync(core()).isSymbolicLink()).toBe(false);
    expect(readdirSync(outside)).toEqual(['notes.txt']);
    rmSync(at('core'), { recursive: true });
    symlinkSync(outside, at('core'));
    await expect(install(fakeBuilds(smallBundle()))).rejects.toMatchObject({
      messageRef: { params: { step: 'inspect', reason: 'link' } },
    });
    expect(readdirSync(outside)).toEqual(['notes.txt']);
  });

  function linked(name: string) {
    const path = join(core(), name);
    writeFileSync(join(home, 'copy'), readFileSync(path));
    rmSync(path);
    symlinkSync(join(home, 'copy'), path);
  }
});

onPosix('an install that is cut or is not alone', () => {
  const STEPS = ['folder core', 'curl -fsSL', 'wc -c', 'tar -xof', 'sync'];

  it.each(STEPS.flatMap((step) => [['before', step] as const, ['after', step] as const]))(
    'is repaired by the next one when the connection ends %s `%s`',
    async (when, step) => {
      const builds = fakeBuilds(smallBundle());
      let cut = false;
      const once = (script: string) => {
        if (cut || !script.includes(step)) return undefined;
        cut = true;
        return 'lost' as const;
      };
      const on = host(when === 'before' ? { before: once } : { after: once });
      await expect(install(builds, on)).rejects.toMatchObject({ code: 'host.offline' });
      if (existsSync(core())) expect(mark()).toBe(pinOf(builds));
      await install(builds);
      expect(names()).toEqual([VERSION]);
      expect(mark()).toBe(pinOf(builds));
    },
  );

  it('leaves one whole version when two desktops install at once', async () => {
    const builds = [fakeBuilds(smallBundle()), fakeBuilds(smallBundle())];
    const done = await Promise.all(
      [NS, OTHER].map((namespace, i) =>
        install(builds[i] ?? fakeBuilds(smallBundle()), host({ namespace })),
      ),
    );
    expect(done).toHaveLength(2);
    expect(names()).toEqual([VERSION]);
    expect(readdirSync(core()).sort()).toEqual(['.complete', 'app', 'bin']);
  });

  it('leaves the rests of another desktop alone for a day', async () => {
    mkdirSync(at('core', `1.0.0.tmp-${OTHER}-1`), { recursive: true });
    mkdirSync(at('core', `1.0.0.tmp-${OTHER}-2`));
    utimesSync(at('core', `1.0.0.tmp-${OTHER}-2`), 1_700_000_000, 1_700_000_000);
    await install(fakeBuilds(smallBundle()));
    expect(names().sort()).toEqual([`1.0.0.tmp-${OTHER}-1`, VERSION].sort());
  });
});

onPosix('a host that cannot take it', () => {
  const refused = (reason: string, step = 'inspect') => ({
    code: 'host.install_failed',
    messageRef: { params: { step, reason } },
  });

  it.each(['tar', 'gzip'])('says that %s is missing before it downloads', async (name) => {
    // Every program of this host is a link, so one of them can be left out.
    for (const other of 'awk cat chmod curl cut find mkdir mv rm sed sha256sum sync tar gzip touch wc'
      .split(' ')
      .filter((tool) => tool !== name && tool !== 'curl')) {
      const from = ['/usr/bin', '/bin']
        .map((dir) => join(dir, other))
        .find((path) => existsSync(path));
      if (from) symlinkSync(from, join(tools, other));
    }
    const builds = fakeBuilds(smallBundle());
    await expect(install(builds, host({ path: tools }))).rejects.toMatchObject(
      refused('no_' + name),
    );
    expect(builds.downloads).toEqual([]);
  });

  it.each([
    [
      'read_only',
      'mkdir',
      'echo "mkdir: cannot create directory: Read-only file system" >&2; exit 1',
    ],
    [
      'disk_full',
      'mkdir',
      'echo "mkdir: cannot create directory: Disk quota exceeded" >&2; exit 1',
    ],
    ['noexec', 'chmod', '[ -d "$2" ] || set -- 600 "$2"; exec /bin/chmod "$@"'],
  ])('says %s before it downloads', async (reason, name, body) => {
    program(name, body);
    const builds = fakeBuilds(smallBundle());
    await expect(install(builds)).rejects.toMatchObject(
      reason === 'disk_full' ? { code: 'host.disk_full' } : refused(reason),
    );
    expect(builds.downloads).toEqual([]);
    expect(names()).toEqual([]);
  });

  it.each([
    ['glibc', `echo "node: /lib/libc.so.6: version 'GLIBC_2.31' not found" >&2; exit 1`, 'glibc'],
    ['anything else', 'echo no >&2; exit 1', 'not_runnable'],
  ])('refuses a version that does not run: %s', async (_, body, reason) => {
    const bundle = smallBundle([file('bin/node', `#!/bin/sh\n${body}\n`, true)]);
    await expect(install(fakeBuilds(bundle))).rejects.toMatchObject(refused(reason, 'unpack'));
    expect(names()).toEqual([]);
  });

  it('refuses a full disk and leaves nothing of the try', async () => {
    program(
      'tar',
      'cat > /dev/null; echo "tar: x: Cannot write: No space left on device" >&2; exit 2',
    );
    await expect(install(fakeBuilds(smallBundle()))).rejects.toMatchObject({
      code: 'host.disk_full',
    });
    expect(names()).toEqual([]);
  });

  it('refuses a version without its parts', async () => {
    const bundle = smallBundle([file('bin/node', 'x', false)]);
    await expect(install(fakeBuilds(bundle))).rejects.toMatchObject(
      refused('incomplete', 'unpack'),
    );
  });

  it('is not confused by what a login file prints', async () => {
    const shell = ['/bin/sh', '-c', 'echo ok ready /; echo; exec /bin/sh -s'];
    await expect(install(fakeBuilds(smallBundle()), host({ shell }))).resolves.toEqual({
      reused: false,
    });
  });

  it('has no answer when the shell is not one', async () => {
    await expect(
      install(fakeBuilds(smallBundle()), host({ shell: ['/bin/cat'] })),
    ).rejects.toMatchObject({ code: 'host.install_failed' });
  });
});
