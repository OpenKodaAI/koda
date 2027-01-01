import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launcher } from '../../scripts/host-bundle/application';
import { problems } from '../../scripts/host-bundle/check';
import { PORTABLE_CHECK, portableEntries } from '../../scripts/host-bundle/portable';
import { NODE_FITS } from '../../src/core/hosts/install/portable';

/** The start itself is the CI job `host-bundles`, with a Node 24 on Debian 11 (`smoke.sh`). */
describe.skipIf(process.platform === 'win32')('the `portable` bundle (L29 §5.6, R5285)', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'koda-portable-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function start(node: string) {
    const at = join(dir, 'koda-core');
    writeFileSync(at, launcher('abc', 'portable').data, { mode: 0o755 });
    const env = { PATH: process.env['PATH'], KODA_NODE: node };
    const { status, stdout, stderr } = spawnSync('/bin/sh', [at, 'version'], {
      env,
      encoding: 'utf8',
    });
    return { status, stdout, stderr };
  }

  it('L29 AC 18: starts on a Node that has what it needs, and says so on another', () => {
    const right = join(dir, 'right');
    writeFileSync(right, '#!/bin/sh\ncase $* in *serialize*) exit 0 ;; esac\necho "started $*"\n', {
      mode: 0o755,
    });
    expect(start(right)).toMatchObject({
      status: 0,
      stdout: expect.stringMatching(/^started .*version/),
    });
    const missing = { status: 69, stdout: '', stderr: expect.stringContaining('Node 24') };
    expect(start(join(dir, 'none'))).toMatchObject(missing);
    const fits = process.versions.node.startsWith('24.') && 'serialize' in DatabaseSync.prototype;
    if (!fits) expect(start(process.execPath)).toMatchObject(missing);
  });

  it('L24b §5.29: asks the Node the same as the installer does before it brings the bundle', () => {
    expect(PORTABLE_CHECK.join('\n')).toContain(`ok='${NODE_FITS}'`);
  });

  it('L29 AC 18: has no native module, and its check finds one', () => {
    const own = portableEntries().map((entry) => ({ ...entry, kind: 'file' as const }));
    const found = (entries: typeof own) =>
      problems(entries, 'portable', '/build').filter((problem) => !problem.startsWith('missing: '));
    expect(found(own)).toEqual([]);
    const path = 'app/node_modules/better-sqlite3/build/Release/better_sqlite3.node';
    expect(
      found([...own, { path, data: Buffer.alloc(1), executable: false, kind: 'file' }]),
    ).toEqual(['does not belong here: ' + path]);
  });
});
