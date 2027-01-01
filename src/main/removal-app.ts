import { app } from 'electron';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import { KodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { ownKeychain } from './bridge/own-keychain';
import { CoreSupervisor } from './core-supervisor';
import { realMainClock } from './crash-history';
import { createDesk } from './desk';
import { electronHost } from './electron-host';
import { prepareRemoval } from './prepare-removal';
import { finishWipe } from './removal-rest';
import { mainStrings } from './strings';

/**
 * `Koda --prepare-removal [--wipe-data]` (L01 §3.6, L29 §5.11): the Core of a usual start in safe
 * mode, so that no agent begins to work while Koda leaves, with main's side of the bridge and
 * without a window, a dialog or the tray.
 */
export function runRemoval(
  dataDir: string,
  { wipeData }: { wipeData: boolean },
  print: (line: string) => void,
): Promise<number> {
  const strings = mainStrings('en');
  let fail: () => void = () => undefined;
  const failed = new Promise<never>((_, reject) => {
    fail = () => reject(new KodaError('core.unavailable'));
  });
  failed.catch(() => undefined);
  // Only the end of this run ends the app.
  app.on('window-all-closed', () => undefined);
  const supervisor = new CoreSupervisor({
    ...{ dataDir, strings, once: true },
    appVersion: app.getVersion(),
    host: electronHost(),
    // The wipe takes the anchor out too (L02 §5.11).
    anchorKeychain: ownKeychain(),
    desk: createDesk({ strings, open: () => undefined, post: () => undefined }).handlers,
    ui: { updating: () => undefined, failed: fail, blocked: fail },
    log: (line) => void process.stderr.write(`[main] ${line}\n`),
  });
  return prepareRemoval({
    ...{ clock: realMainClock, wipeData, print },
    lock: () => app.requestSingleInstanceLock(),
    async connect() {
      await app.whenReady();
      app.dock?.hide();
      supervisor.start();
      const port = new Promise<Electron.MessagePortMain>((resolve) =>
        supervisor.requestWindowlessPort(resolve),
      );
      const link = await Promise.race([port, failed]);
      link.start();
      const client: KodaClient = createORPCClient(new RPCLink({ port: link }));
      return async (input) => {
        const answer = await Promise.race([client.app.prepareRemoval(input), failed]);
        return answer.value;
      };
    },
    stop: (deadlineMs) => supervisor.stop('quit', deadlineMs),
    finish: () => finishWipe(dataDir),
  });
}
