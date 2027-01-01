import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { fakeBuilds, file, folderHost, smallBundle } from '../../../../test/fixtures/folder-host';
import { createIdGenerator, FakeClock } from '../../kernel';
import { createHostInstaller } from './installer';

/** The key of the link, the versions and the start of a Core on a host (L24b §5.13). */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const signal = new AbortController().signal;
let home: string;
const at = (...path: string[]) => join(home, '.koda', ...path);
const data = (...path: string[]) => at('n', NS, 'data', ...path);
const host = () => folderHost({ home, namespace: NS });
/** A Core whose start ends with this code. */
const starts = (code: number) =>
  createHostInstaller({
    builds: fakeBuilds(
      smallBundle([
        file('bin/koda-core', `#!/bin/sh\necho "$0" >> "$HOME/started"\nexit ${code}\n`, true),
      ]),
    ),
    ids: createIdGenerator(new FakeClock()),
  });

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "koda core's ")));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
});

describe.skipIf(process.platform === 'win32')('the Core of a host', () => {
  it('has the key of its link in a file that only its user reads, and never half of it', async () => {
    const installer = starts(0);
    await installer.ensureCore(host(), '1.2.3', { signal });
    await installer.placeKey(host(), new Uint8Array(32).fill(7), signal);
    expect(readFileSync(data('link.key'))).toEqual(Buffer.alloc(32, 7));
    expect(statSync(data('link.key')).mode & 0o777).toBe(0o600);
    expect(statSync(data()).mode & 0o777).toBe(0o700);
    // The next key takes its place, also when that one was open to others.
    chmodSync(data('link.key'), 0o644);
    await installer.placeKey(host(), new Uint8Array(32).fill(9), signal);
    expect(readFileSync(data('link.key'))).toEqual(Buffer.alloc(32, 9));
    expect(statSync(data('link.key')).mode & 0o777).toBe(0o600);
    expect(readdirSync(data())).toEqual(['link.key']);
  });

  it('never writes the key through a link', async () => {
    const installer = starts(0);
    await installer.ensureCore(host(), '1.2.3', { signal });
    const outside = join(home, 'elsewhere');
    mkdirSync(outside);
    rmSync(data(), { recursive: true, force: true });
    mkdirSync(at('n', NS), { recursive: true });
    symlinkSync(outside, data());
    await expect(installer.placeKey(host(), new Uint8Array(32), signal)).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'place', reason: 'link' } },
    });
    expect(readdirSync(outside)).toEqual([]);
  });

  it('is named with the version before it, and a file that says something else names none', async () => {
    const installer = starts(0);
    await installer.ensureCore(host(), '1.2.3', { signal });
    expect(await installer.recorded(host(), signal)).toEqual({});
    await installer.recordVersion(host(), '1.2.3', signal);
    expect(await installer.recorded(host(), signal)).toEqual({ current: '1.2.3' });
    await installer.recordVersion(host(), '1.3.0', signal);
    expect(await installer.recorded(host(), signal)).toEqual({
      current: '1.3.0',
      previous: '1.2.3',
    });
    writeFileSync(at('n', NS, 'core-version'), '../../etc $(id)\n');
    expect(await installer.recorded(host(), signal)).toEqual({});
  });

  it('says that its database is of a later version, and any other failure is one', async () => {
    const options = { signal, loopback: false };
    const newer = starts(4);
    await newer.ensureCore(host(), '1.2.3', { signal });
    await expect(newer.startCore(host(), '1.2.3', options)).rejects.toMatchObject({
      code: 'host.core_newer',
    });
    await rmSync(at('core'), { recursive: true });
    const broken = starts(70);
    await broken.ensureCore(host(), '1.2.3', { signal });
    await expect(broken.startCore(host(), '1.2.3', options)).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'start', reason: 'failed' } },
    });
  });

  it('starts another version than the one of this desktop only when that one is whole', async () => {
    const installer = starts(0);
    await installer.ensureCore(host(), '1.2.3', { signal });
    const other = { signal, loopback: false, other: true };
    const started = () =>
      existsSync(join(home, 'started')) ? readFileSync(join(home, 'started'), 'utf8') : '';
    await expect(installer.startCore(host(), '1.1.0', other)).rejects.toMatchObject({
      messageRef: { params: { step: 'start', reason: 'incomplete' } },
    });
    mkdirSync(at('core/1.1.0/bin'), { recursive: true });
    writeFileSync(at('core/1.1.0/bin/koda-core'), '#!/bin/sh\necho "$0" >> "$HOME/started"\n', {
      mode: 0o755,
    });
    writeFileSync(at('core/1.1.0/.complete'), 'half\n');
    await expect(installer.startCore(host(), '1.1.0', other)).rejects.toMatchObject({
      messageRef: { params: { reason: 'incomplete' } },
    });
    expect(started()).toBe('');
    writeFileSync(at('core/1.1.0/.complete'), `${'a'.repeat(64)}\n`);
    await installer.startCore(host(), '1.1.0', other);
    expect(started()).toContain('core/1.1.0/bin/koda-core');
    // Without that word the version of the manifest is expected.
    await expect(
      installer.startCore(host(), '1.1.0', { signal, loopback: false }),
    ).rejects.toMatchObject({ messageRef: { params: { reason: 'incomplete' } } });
  });
});
