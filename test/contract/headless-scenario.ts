import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeProviderServer, type FakeProviderServer } from '../fake-provider-http';
import { assertLedgerOf, programsOf } from '../invariants';
import { HeadlessCanaries } from './headless-canaries';
import { startCore, type RealCore } from './real-core';

async function createDirs(root: string, prefix = '') {
  const dataDir = join(root, prefix + 'data');
  const home = join(root, prefix + 'home');
  const temp = join(root, prefix + 'temp');
  await mkdir(dataDir);
  await mkdir(home);
  await mkdir(temp);
  await writeFile(join(dataDir, '.koda-dev'), '');
  return { dataDir, home, temp };
}

export type HeadlessScenario = Awaited<ReturnType<typeof headlessScenario>>;

/**
 * After each scenario the invariants of L28 §5.7 are asked: the ledger of each Core that still runs
 * (I1), the scan (I2) and the programs that are left (I8).
 * Only a root created here can reach the scanner. A shared scripted server outlives the scenario.
 */
export async function headlessScenario(shared?: FakeProviderServer) {
  const root = await mkdtemp(join(tmpdir(), 'koda-contract-'));
  const remove = () => rm(root, { recursive: true, force: true });
  try {
    const dirs = await createDirs(root);
    const provider = shared ?? (await startFakeProviderServer());
    const firstRequest = provider.requests.length;
    const ended = programsOf([root]);
    const guard = new HeadlessCanaries();
    const cores: { core: RealCore; dataDir: string }[] = [];
    const launch = async (pair: typeof dirs, faults?: string, codePicker = false) => {
      // Git records physical checkout paths. Keep the picker, worktree root and dev data on the same spelling even when the OS aliases its temp directory.
      const paths = codePicker
        ? {
            home: await realpath(pair.home),
            dataDir: await realpath(pair.dataDir),
            temp: await realpath(pair.temp),
          }
        : pair;
      const core = await startCore(paths, provider, guard, faults, codePicker);
      cores.push({ core, dataDir: pair.dataDir });
      return core;
    };
    const verify = () => guard.verify(root, provider.requests.slice(firstRequest));
    const reconciled = async () => {
      for (const { core, dataDir } of cores)
        if (core.running()) await assertLedgerOf(core.ask, join(dataDir, 'koda.db'));
    };
    const cleanup = async () => {
      try {
        const [ledger] = await Promise.allSettled([reconciled()]);
        const stopped = await Promise.allSettled(cores.map(({ core }) => core.stop()));
        if (!shared) stopped.push(...(await Promise.allSettled([provider.close()])));
        await verify();
        if (stopped.some((result) => result.status === 'rejected'))
          throw new Error('Headless scenario failed to stop');
        if (ledger?.status === 'rejected') throw ledger.reason;
        await ended();
      } finally {
        await remove();
      }
    };
    let closing: Promise<void> | undefined;
    return {
      dirs,
      provider,
      start: (faults?: string, codePicker = false) => launch(dirs, faults, codePicker),
      async peer() {
        const pair = await createDirs(root, 'peer-');
        return { dataDir: pair.dataDir, core: await launch(pair) };
      },
      verify,
      close: () => (closing ??= cleanup()),
    };
  } catch (error) {
    await remove();
    throw error;
  }
}
