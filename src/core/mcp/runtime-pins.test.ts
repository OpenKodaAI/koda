import { describe, expect, it } from 'vitest';
import core from '../../../scripts/host-bundle/node.json';
import { managedRuntimePin, managedRuntimePins } from './runtime-pins';

describe('managed runtimes (L15 §5.17, L29 §5.10)', () => {
  it('binds the archive to its OS, libc, architecture, version and filename', () => {
    const hashes = new Set<string>();
    for (const os of ['darwin', 'linux', 'linux-musl', 'win32'] as const) {
      for (const arch of ['arm64', 'x64'] as const) {
        for (const kind of ['node', 'uv'] as const) {
          const row = managedRuntimePin(kind, { os, arch, macOSVersion: '13.5.0' });
          const host =
            kind === 'uv'
              ? 'github.com'
              : os === 'linux-musl'
                ? 'unofficial-builds.nodejs.org'
                : 'nodejs.org';
          expect(new URL(row.url).hostname).toBe(host);
          expect(row.url).toContain(row.version);
          expect(row.url).toContain(
            kind === 'node' ? arch : arch === 'arm64' ? 'aarch64' : 'x86_64',
          );
          expect(row.url.endsWith(os === 'win32' ? '.zip' : '.tar.gz')).toBe(true);
          hashes.add(row.sha256);
        }
      }
    }
    expect(hashes.size).toBe(16);
    expect(new Set(managedRuntimePins.map((item) => item.sha256)).size).toBe(18);
  });
  it('needs nothing of a plain Linux host that the Core of a host does not need', () => {
    // Node 26 needs `libatomic.so.1`, which such a host lacks. Those hosts have no Node of their own.
    for (const arch of ['arm64', 'x64'] as const)
      expect(managedRuntimePin('node', { os: 'linux', arch }).version).toBe(core.version);
    expect(managedRuntimePin('node', { os: 'linux', arch: 'x64' })).toMatchObject({
      ...{ url: core['linux-x64'].url, bytes: core['linux-x64'].size },
      sha256: core['linux-x64'].sha256,
    });
  });
  it.each(['arm64', 'x64'] as const)(
    'preserves macOS 13.0–13.4 on %s and refuses a missing product version',
    (arch) => {
      const target = { os: 'darwin', arch } as const;
      for (const macOSVersion of ['13.0', '13.4.1']) {
        const pin = managedRuntimePin('node', { ...target, macOSVersion });
        expect(pin.version).toBe('22.24.0');
        expect(pin.url).toBe(
          'https://nodejs.org/dist/v22.24.0/node-v22.24.0-darwin-' + arch + '.tar.gz',
        );
      }
      for (const macOSVersion of ['13.5', '13.10', '14.0.1', '27.2']) {
        expect(
          managedRuntimePin('node', { ...target, macOSVersion }).compatibility,
        ).toBeUndefined();
      }
      expect(() => managedRuntimePin('node', target)).toThrow();
      expect(() => managedRuntimePin('node', { ...target, macOSVersion: '12.4' })).toThrow();
    },
  );
});
