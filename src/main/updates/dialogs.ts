import { app, dialog, shell } from 'electron';
import { nativeDialog } from '../computer/native-dialogs';
import type { MainStrings } from '../strings';
import { releasePage } from './names';
import type { GoBackDeps } from './recovery';

const LOSS_BUTTONS = ['shell.goBack.confirm', 'shell.quit.cancel'] as const;

/** The windows of the system for "Go back" (L29 §5.5): the renderer may not run. */
export function goBackDialogs(
  strings: MainStrings,
  page: string,
  appImage: boolean,
): Pick<GoBackDeps, 'confirm' | 'steps' | 'failed'> {
  const ask = (message: string, detail: string, buttons: string[], cancelId: number) =>
    nativeDialog(() =>
      dialog.showMessageBox({
        ...{ type: 'warning', message, detail, buttons, cancelId, defaultId: 0, noLink: true },
      }),
    );
  const system = {
    darwin: 'shell.goBack.stepsDarwin',
    win32: 'shell.goBack.stepsWin32',
    linux: appImage ? 'shell.goBack.stepsAppImage' : 'shell.goBack.stepsDeb',
  }[process.platform as 'darwin' | 'win32' | 'linux'];

  return {
    async confirm({ previousVersion: version, updatedAt, backupBytes }) {
      const locale = app.getLocale();
      const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' });
      const size = new Intl.NumberFormat(locale, {
        ...{ style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 },
      });
      const { response } = await ask(
        strings.t('shell.goBack.title', { version }),
        strings.t('shell.goBack.detail', {
          ...{ version, date: date.format(new Date(updatedAt)) },
          size: size.format(backupBytes / 1_000_000),
        }),
        LOSS_BUTTONS.map((key) => strings.t(key)),
        1,
      );
      return response === 0;
    },
    async steps(version, first) {
      // An unknown version has only the list of them.
      const url = version ? releasePage(page, version) : `${page}/releases`;
      const open = () => void shell.openExternal(url).catch(() => undefined);
      if (first) open();
      for (;;) {
        const { response } = await ask(
          strings.t('shell.goBack.stepsTitle'),
          strings.t(system, { version }).replace('  ', ' '),
          ['shell.coreFailed.quit', 'shell.goBack.open', 'shell.goBack.stay'].map((key) =>
            strings.t(key),
          ),
          0,
        );
        if (response === 1) open();
        else return response === 2 ? 'stay' : 'quit';
      }
    },
    async failed() {
      await nativeDialog(() =>
        dialog.showMessageBox({
          type: 'error',
          message: strings.t('shell.goBack.failed'),
          detail: strings.t('shell.goBack.failedDetail'),
        }),
      );
    },
  };
}
