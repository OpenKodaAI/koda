import { app, dialog, shell } from 'electron';
import type { MainStrings } from './strings';

/**
 * The launcher of the AppImage starts Koda with this word, and without the sandbox of Chromium, when
 * the system gives the file no user namespaces (L29 §5.1, R5659). Koda then only says so.
 */
export const startedBare = (argv: readonly string[]): boolean => argv.includes('--koda-no-sandbox');

/** Says what a person can do and ends. Nothing of Koda starts: no data is opened, no page is shown. */
export async function refuseBare(strings: () => MainStrings, page: string): Promise<void> {
  await app.whenReady();
  const words = strings();
  const t = (key: string) => words.t(key);
  process.stderr.write(`${t('shell.noSandbox.title')}. ${page}\n`);
  const { response } = await dialog.showMessageBox({
    type: 'error',
    message: t('shell.noSandbox.title'),
    detail: t('shell.noSandbox.detail'),
    buttons: [t('shell.noSandbox.open'), t('shell.coreFailed.quit')],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) await shell.openExternal(page).catch(() => undefined);
  app.exit(1);
}
