import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { HostTarget } from '@koda/contracts/host-builds';
import { createTestIdGenerator } from '../../../kernel/ids';
import { FakeClock } from '../../../kernel/clock';
import { fakeWindows, hasWine, ownName } from '../../windows/testing';
import { createHostInstaller } from '../installer';
import type { HelperName, HostBuilds, InstallHost } from '../ports';

/** `koda-desk.exe` on its way to a Windows host (L23 §5.11, L24b §5.30). */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const signal = new AbortController().signal;
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const pinOf = (data: string | Buffer) => ({ size: Buffer.byteLength(data), sha256: hash(data) });

function builds(targets: readonly HostTarget[]): HostBuilds {
  const entry = (target: HostTarget) => ({ kodaHook: pinOf('hook'), kodaDesk: pinOf(target) });
  return {
    manifest: {
      coreBundles: {},
      hostHelpers: Object.fromEntries(targets.map((target) => [target, entry(target)])),
    },
    download: () => Promise.reject(new Error('no download')),
    helper: (target, name) =>
      Promise.resolve(Readable.from([Buffer.from(name === 'kodaHook' ? 'hook' : target)])),
  };
}

/** A host that says what a script of Koda says there. */
function host(target: HostTarget, root = 'C:\\Users\\ada\\.koda') {
  const uploads: [path: string, text: string, mode: number][] = [];
  const on: InstallHost = {
    target,
    namespace: NS,
    script(text) {
      const mark = /koda-[0-9A-HJKMNP-TV-Z]{26}/.exec(text)?.[0] ?? '';
      const state = uploads.length > 0 ? 'ready' : 'absent';
      const words = text.includes('Test-Self') ? state : `ok ${root}`;
      return Promise.resolve({ code: 0, stdout: `${mark} ${words}\n`, stderr: '' });
    },
    async upload(path, body, { mode }) {
      uploads.push([path, Buffer.concat(await body.toArray()).toString(), mode]);
    },
  };
  return { on, uploads };
}
const ids = createTestIdGenerator(new FakeClock());
const ensure = (made: HostBuilds, on: InstallHost, name: HelperName = 'kodaDesk') =>
  createHostInstaller({ builds: made, ids }).ensureHelper(on, name, signal);

describe('the programs of a Windows host', () => {
  it.each([
    ['the one for its processor', ['win32-x64', 'win32-arm64'], 'win32-arm64', 'win32-arm64'],
    ['the one for the other processor when it is alone', ['win32-x64'], 'win32-arm64', 'win32-x64'],
    ['never one of ARM on another', ['win32-x64', 'win32-arm64'], 'win32-x64', 'win32-x64'],
  ] as const)('L23 AC 32: takes %s', async (_, targets, target, taken) => {
    const { on, uploads } = host(target);
    const path = `C:\\Users\\ada\\.koda\\bin\\${hash(taken)}\\koda-desk.exe`;
    expect(await ensure(builds(targets), on)).toBe(path);
    expect(uploads).toEqual([[`${path}.tmp-${NS}`, taken, 0o700]]);
  });

  it('takes the supervisor of the other processor, as its driver does', async () => {
    const { on, uploads } = host('win32-arm64');
    await ensure(builds(['win32-x64', 'win32-arm64']), on, 'kodaHook');
    expect(uploads[0]?.[0]).toContain(hash('hook'));
  });

  it('brings nothing that this version of Koda does not have, and nothing that is for no Windows', async () => {
    const { on, uploads } = host('win32-x64');
    expect(await ensure(builds([]), on)).toBeUndefined();
    await expect(ensure(builds(['win32-x64']), on, 'kodaNetbridge')).rejects.toMatchObject({
      code: 'host.unsupported_platform',
    });
    expect(uploads).toEqual([]);
  });

  it('writes nowhere when the host says a folder that is none', async () => {
    const { on, uploads } = host('win32-x64', '\\\\server\\ada\\..\\.koda');
    await expect(ensure(builds(['win32-x64']), on)).rejects.toMatchObject({
      code: 'host.install_failed',
    });
    expect(uploads).toEqual([]);
  });
});

const DESK = resolve('out/helpers/win32-x64/koda-desk.exe');
const isBuilt = statSync(DESK, { throwIfNoEntry: false })?.isFile() ?? false;
it.runIf(hasWine && isBuilt)(
  'L23 AC 32: the real program passes its own test on the host and is used again',
  { timeout: 120_000 },
  async () => {
    const there = await fakeWindows('powershell');
    onTestFinished(there.close);
    const bytes = readFileSync(DESK);
    let opened = 0;
    const made: HostBuilds = {
      ...builds([]),
      manifest: {
        coreBundles: {},
        hostHelpers: { 'win32-x64': { kodaHook: pinOf('hook'), kodaDesk: pinOf(bytes) } },
      },
      helper: () => {
        opened++;
        return Promise.resolve(createReadStream(DESK));
      },
    };
    const on = { ...there.driver, target: 'win32-x64' as const };
    const path = await ensure(made, on);
    expect(path).toMatch(/\\koda-desk\.exe$/);
    expect(hash(readFileSync(ownName(path ?? '')))).toBe(hash(bytes));
    expect(await ensure(made, on)).toBe(path);
    expect(opened).toBe(1);
  },
);
