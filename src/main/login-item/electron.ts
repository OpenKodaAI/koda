import { homedir } from 'node:os';
import { app } from 'electron';
import { ownAppImage } from '../app-image';
import { manifestOf } from '../crash/electron';
import { plainFiles } from './files';
import { createLoginItem, HIDDEN_FLAG, type LoginItem, type LoginItemSystem } from './index';

/** Windows compares the whole command, so it is asked with the words it was given. */
const WORDS = { args: [HIDDEN_FLAG] };
const APP_SERVICE = { type: 'mainAppService' } as const;

const service: LoginItemSystem['service'] =
  process.platform === 'win32'
    ? {
        set: (openAtLogin) => app.setLoginItemSettings({ openAtLogin, ...WORDS }),
        on() {
          const now = app.getLoginItemSettings(WORDS);
          // Off in the settings of Windows: the entry is there and starts nothing.
          return now.openAtLogin && now.executableWillLaunchAtLogin;
        },
      }
    : {
        set: (openAtLogin) => app.setLoginItemSettings({ openAtLogin, ...APP_SERVICE }),
        on: () => app.getLoginItemSettings(APP_SERVICE).openAtLogin,
      };

let item: LoginItem | undefined;
export const loginItem = (): LoginItem =>
  (item ??= createLoginItem({
    platform: process.platform,
    track: app.isPackaged ? (manifestOf()?.signingTrack ?? 'unsigned') : undefined,
    executable: ownAppImage(process.env, process.execPath) ?? process.execPath,
    home: homedir(),
    config: process.platform === 'linux' ? app.getPath('appData') : '',
    files: plainFiles,
    service,
  }));

/** Nobody asked to see a window: the system started Koda at login. */
export const startsHidden = (argv: readonly string[]): boolean =>
  argv.includes(HIDDEN_FLAG) ||
  // The app service of macOS starts the app without words.
  (process.platform === 'darwin' && app.getLoginItemSettings(APP_SERVICE).wasOpenedAtLogin);
