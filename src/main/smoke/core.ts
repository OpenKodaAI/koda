import type { KodaErrorData } from '@koda/contracts/errors';
import { CoreSupervisor } from '../core-supervisor';
import { realMainClock } from '../crash-history';
import { electronHost } from '../electron-host';
import { mainStrings } from '../strings';
import type { Step } from './runner';

const LOOK_MS = 50;
export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => void realMainClock.setTimer(ms, resolve));

/**
 * The Core of the package on an empty data directory: it makes the database, runs every migration
 * and answers a call. It is the Core of a usual start, only without the windows and the dialogs.
 */
export function smokeCore(dataDir: string, appVersion: string) {
  let failure: string | undefined;
  const failed = (error: KodaErrorData | undefined) => void (failure ??= error?.code ?? 'no code');
  const supervisor = new CoreSupervisor({
    dataDir,
    appVersion,
    // A run that leaves nothing behind changes no setting of the system.
    host: { ...electronHost(), setLoginItem: () => ({ ok: false, method: 'none' }) },
    strings: mainStrings('en'),
    ui: { updating: () => {}, failed, blocked: () => void (failure ??= 'data directory in use') },
    log: (line) => void process.stderr.write(`[smoke] ${line}\n`),
  });
  const step: Step = {
    name: 'core',
    async run() {
      supervisor.start();
      while (supervisor.state === 'starting' && !failure) await wait(LOOK_MS);
      if (failure || supervisor.state !== 'running')
        throw new Error(`the Core is ${supervisor.state}: ${failure ?? 'it ended'}`);
      await supervisor.callCore('activity.read', {}, 5_000);
      return 'database made, migrations run, call answered';
    },
  };
  return { step, stop: () => supervisor.stop('quit', 5_000) };
}
