import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserBuild } from '@koda/contracts/browser-builds';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { createProcesses } from '../../processes';
import { openZipEntry, readZipDirectory, writeZip } from '../../storage';
import { installedChromium } from './chromium-fixture';
import { startsOnce } from './first-start';
import { createInstaller } from './install';
import { loadChromium } from './vendor';

/**
 * The first start of an installed engine with a real Chromium. The archive holds a small program
 * that becomes the Chromium of this machine, because the real archive has 170 MB.
 */
const executable = installedChromium();
const revision = '1243';

describe.skipIf(executable === null || process.platform !== 'linux')(
  'the first start of an installed engine (L23 §5.1)',
  () => {
    let t: MigratedTestDb;
    let env: Record<string, string>;
    beforeEach(() => {
      t = migratedTestDb();
      env = { PATH: process.env.PATH ?? '', HOME: t.dir };
    });
    afterEach(() => t.close());

    async function installer(script: string) {
      const archive = join(t.dir, 'fixture.zip');
      await writeZip(archive, [
        { name: 'chrome-linux64/chrome', bytes: Buffer.from(script), mode: 0o100755 },
      ]);
      const bytes = readFileSync(archive);
      const build: BrowserBuild = {
        revision,
        url: 'https://builds.test/chrome.zip',
        mirrorUrl: 'https://mirror.test/chrome.zip',
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const { registry } = createProcesses({
        db: t.db,
        clock: realClock,
        ids: t.ids,
        logger: t.logger,
        bootId: 'boot-1',
        platform: 'linux',
        envPolicy: { isAllowedName: () => true },
      });
      return createInstaller({
        root: join(t.dir, 'ms-playwright'),
        temporaryRoot: join(t.dir, 'browser-install'),
        platform: 'linux',
        arch: 'x64',
        revision: () => revision,
        build: () => build,
        engine: () => 'playwright-chromium',
        channel: () => null,
        download: () =>
          Promise.resolve({ body: createReadStream(archive), close: () => Promise.resolve() }),
        zip: { list: readZipDirectory, open: openZipEntry },
        launches: (path) =>
          startsOnce(path, {
            registry,
            platform: 'linux',
            report: () => Promise.resolve(),
            logger: t.logger,
            chromium: loadChromium,
            env: () => env,
            // Tests run as root in a container, where Chromium has no sandbox.
            chromiumSandbox: false,
          }),
        clock: realClock,
        onChange: () => undefined,
        ids: t.ids,
        logger: t.logger,
      });
    }
    const processes = () =>
      t.db.conn
        .prepare<[], { pid: number; ended_at: number | null }>(
          'select pid, ended_at from processes',
        )
        .all();

    it('L23 AC 21: an engine that starts takes its place, and its first process ends', async () => {
      const install = await installer(`#!/bin/sh\nexec '${executable ?? ''}' "$@"\n`);
      await install.install(new AbortController().signal);
      expect(install.status().engineInstalled).toBe(true);
      const [first] = processes();
      expect(first?.ended_at).toEqual(expect.any(Number));
      await vi.waitFor(() => expect(() => process.kill(first?.pid ?? 1, 0)).toThrow());

      // Another revision in the marker: installed again before the first use.
      const marker = join(t.dir, 'ms-playwright', `chromium-${revision}`, 'INSTALLATION_COMPLETE');
      writeFileSync(marker, '1');
      expect(install.status().engineInstalled).toBe(false);
      await install.ready();
      expect(readFileSync(marker, 'utf8')).toBe(revision);
      expect(processes()).toHaveLength(2);
    });

    it('L23 AC 21: an engine that does not start leaves nothing', async () => {
      const install = await installer('#!/bin/sh\nexit 1\n');
      await expect(install.install(new AbortController().signal)).rejects.toMatchObject({
        code: 'computer.install_failed',
        messageRef: { params: { reason: 'launch' } },
      });
      expect(readdirSync(t.dir)).not.toContain('ms-playwright');
      expect(readdirSync(join(t.dir, 'browser-install'))).toEqual([]);
    });
  },
);
