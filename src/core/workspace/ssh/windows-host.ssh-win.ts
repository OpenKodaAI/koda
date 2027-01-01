import { execFileSync } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { userInfo } from 'node:os';
import { afterAll, beforeAll, describe } from 'vitest';
import { realWindows, type RealWindows } from '../../hosts/posix/testing';
import { workspaceContract } from '../contract';
import { join } from '../contract-more';
import { rootsGuard } from '../guard';
import { hostWorkspace } from './testing';

/** The tools on a real Windows host, once for each tier (L08 §5.7, L24b §5.30). CI alone. */

describe.each([
  { tier: 'winsup', ids: 'L24b AC 50, L08 AC 33' },
  { tier: 'powershell', ids: 'L24b AC 81, L08 AC 33' },
] as const)('$ids: the tools with $tier', ({ tier }) => {
  let host: RealWindows;
  beforeAll(async () => {
    host = await realWindows(tier === 'powershell');
    // The trash is of the signed-in person alone. The runner looks at it as well.
    const { stdout, code } = await host.driver.script(
      `& icacls.exe '${host.driver.trash}' '/grant' '${userInfo().username}:(OI)(CI)F' '/Q'; exit $LASTEXITCODE`,
      { timeoutMs: 60_000, signal: new AbortController().signal },
    );
    if (code !== 0) throw new Error(`icacls: ${stdout}`);
  }, 180_000);
  afterAll(() => host?.close());

  /** What lies there is older by this much, for as long as the host looks for what is too old. */
  async function purge(ms: number): Promise<number> {
    const { trash } = host.driver;
    const all = async () =>
      (
        await Promise.all((await fsp.readdir(trash)).map((run) => fsp.readdir(join(trash, run))))
      ).flat().length;
    const move = async (by: number) => {
      for (const run of await fsp.readdir(trash))
        for (const name of await fsp.readdir(join(trash, run))) {
          const path = join(trash, run, name);
          const { atime, mtimeMs } = await fsp.stat(path);
          await fsp.utimes(path, atime, new Date(mtimeMs + by));
        }
    };
    const before = await all();
    await move(-ms);
    await host.again();
    const left = await all();
    if (left) await move(ms);
    return before - left;
  }

  workspaceContract(`SshWorkspace over Windows with ${tier}`, async () => {
    const base = host.folder('tools');
    const [root, outside, denied] = ['root', 'outside', '.ssh'].map((name) => join(base, name)) as [
      string,
      string,
      string,
    ];
    for (const path of [root, outside, denied]) await fsp.mkdir(path);
    const guard = rootsGuard({
      ...{ readRoots: [], writeRoots: [root], denylist: [denied] },
      caseInsensitive: true,
    });
    const { trash } = host.driver;
    return {
      ...{ root, outside, denied, files: fsp, trashDir: trash, purge },
      ...hostWorkspace(host.driver, guard),
      pass: () => undefined,
      async cleanup() {
        for (const run of await fsp.readdir(trash))
          await fsp.rm(join(trash, run), { recursive: true, force: true });
        execFileSync('cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', base]);
      },
    };
  });
});
