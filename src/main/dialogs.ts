import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserWindow, dialog, shell } from 'electron';
import type { KodaErrorData } from '@koda/contracts/errors';
import { nativeDialog } from './computer/native-dialogs';
import { isHeadlessCoreHolder, psProbe, type LockHolder } from './process-identity';
import { isolatedPreferences } from './hardening';
import { QUIT_BUTTONS, type QuitAnswer } from './quit-gate';
import type { MainStringKey, MainStrings } from './strings';
import { writeRestoreRequest } from './restore-request';
import { failedChoices, type FailedChoice } from './supervisor-ports';
import { frameColor } from './window-frame';

const FAILED_LABELS: Record<FailedChoice, MainStringKey> = {
  restart: 'shell.coreFailed.restart',
  restore: 'shell.coreFailed.restore',
  'open-logs': 'shell.coreFailed.openLogs',
  'go-back': 'shell.coreFailed.goBack',
  quit: 'shell.coreFailed.quit',
};

/**
 * The native dialogs and the "Updating your data…" window of the supervisor (L01 §4.1, §5.1,
 * §5.5). Native because the renderer may not be running.
 */
export function supervisorUi(
  strings: MainStrings,
  actions: {
    restart(): void;
    retry(): void;
    quit(): void;
    dataDir: string;
    /** The earlier version whose data can come back (L29 §5.5). */
    recovery(leaving?: string): Promise<{ previousVersion: string } | undefined>;
    /** `false`: nothing was asked of the Core. */
    goBack(version: string, leaving?: string): Promise<boolean>;
  },
) {
  let updating: BrowserWindow | undefined;

  const ask = async (message: string, detail: string, buttons: string[]) => {
    const result = await nativeDialog(() =>
      dialog.showMessageBox({
        type: 'warning',
        message,
        detail,
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
        noLink: true,
      }),
    );
    return result.response;
  };

  return {
    updating(show: boolean): void {
      if (!show) {
        updating?.destroy();
        updating = undefined;
        return;
      }
      if (updating) return;
      updating = new BrowserWindow({
        width: 320,
        height: 96,
        resizable: false,
        minimizable: false,
        maximizable: false,
        frame: false,
        show: true,
        backgroundColor: frameColor(),
        webPreferences: isolatedPreferences(),
      });
      updating.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      updating.webContents.on('will-frame-navigate', (event) => event.preventDefault());
      updating.webContents.on('will-redirect', (event) => event.preventDefault());
      const text = escapeHtml(strings.t('shell.updating'));
      const html =
        `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" ` +
        `content="default-src 'none'; style-src 'unsafe-inline'">` +
        `<html style="color-scheme:light dark"><body style="margin:0;display:grid;` +
        `place-items:center;height:100vh;font:14px system-ui;background:${frameColor()};` +
        `color:CanvasText">${text}</body></html>`;
      void updating.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    },
    failed(error: KodaErrorData | undefined): void {
      const code = error?.code ?? 'core.internal';
      // The data belongs to a newer version: that one is left.
      const newer =
        code === 'db.newer_than_app' ? error?.message.params?.['appVersion'] : undefined;
      const leaving = typeof newer === 'string' ? newer : undefined;
      const loop = async (): Promise<void> => {
        const version = (await actions.recovery(leaving).catch(() => undefined))?.previousVersion;
        const choices = failedChoices(error?.code, version !== undefined);
        const detail = choices.includes('restart')
          ? strings.t('shell.coreFailed.detail', { code })
          : strings.t('shell.coreFailed.detailNoRetry', { code });
        const labels = choices.map((choice) =>
          strings.t(FAILED_LABELS[choice], { version: version ?? '' }),
        );
        const choice = choices[await ask(strings.t('shell.coreFailed.title'), detail, labels)];
        if (choice === 'restart') return actions.restart();
        if (choice === 'go-back' && version !== undefined)
          return (await actions.goBack(version, leaving)) ? actions.restart() : loop();
        if (choice === 'restore') {
          // The same confirmation as `storage.restore`; the replaced data is kept (L02 §5.8).
          const confirmed = await ask(
            strings.t('storage.confirm.restore.title'),
            strings.t('storage.confirm.restore.detail'),
            [strings.t('shell.coreFailed.restore'), strings.t('shell.quit.cancel')],
          );
          if (confirmed !== 0) return loop();
          writeRestoreRequest(actions.dataDir, new Date());
          return actions.restart();
        }
        if (choice !== 'open-logs') return actions.quit();
        await shell.openPath(join(actions.dataDir, 'logs'));
        return loop();
      };
      void loop();
    },
    blocked(holder: { pid: number; kind: string }): void {
      // Stopping the holder is offered on POSIX only (Windows needs the named shutdown event).
      const canStop = process.platform !== 'win32' && holder.kind === 'headless' && holder.pid > 0;
      const buttons = [strings.t('shell.blocked.retry')];
      if (canStop) buttons.push(strings.t('shell.blocked.stop'));
      buttons.push(strings.t('shell.blocked.quit'));
      void ask(
        strings.t('shell.blocked.title'),
        strings.t('shell.blocked.detail', { pid: holder.pid }),
        buttons,
      ).then(async (answer) => {
        if (answer === 0) return actions.retry();
        if (!canStop || answer !== 1) return actions.quit();
        const confirmed = await ask(
          strings.t('shell.blocked.title'),
          strings.t('shell.blocked.stopConfirm', { pid: holder.pid }),
          [strings.t('shell.blocked.stop'), strings.t('shell.quit.cancel')],
        );
        if (confirmed === 0 && (await stopHeadlessCore(actions.dataDir, holder.pid))) {
          await lockReleased(actions.dataDir);
        }
        actions.retry();
      });
    },
  };
}

/**
 * SIGTERM to the headless Core holding the data dir, which drains (§5.5). Sent only when the pid
 * of `koda.lock.json` is still that headless Core: kind `headless`, a process start time that fits
 * the lock's `startedAt`, and the headless Core's command line (L01 §5.1, `process-identity.ts`).
 */
async function stopHeadlessCore(dataDir: string, pid: number): Promise<boolean> {
  try {
    const info = JSON.parse(readFileSync(join(dataDir, 'koda.lock.json'), 'utf8')) as LockHolder;
    if (!(await isHeadlessCoreHolder(info, pid, psProbe()))) return false;
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    // Gone already, or not ours (EPERM): the retry reports the lock state.
    return false;
  }
}

/** A clean drain deletes `koda.lock.json`; waits for that, up to 20 s (L01 §5.1). */
async function lockReleased(dataDir: string): Promise<void> {
  const file = join(dataDir, 'koda.lock.json');
  for (let waited = 0; waited < 20_000 && existsSync(file); waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * The renderer did not confirm delivery. The safe default keeps the window. The signal closes the
 * question when nothing is left to lose.
 */
export async function askLeaveWithoutAnswers(
  strings: MainStrings,
  signal: AbortSignal,
): Promise<boolean> {
  const result = await nativeDialog(() =>
    dialog.showMessageBox({
      type: 'warning',
      signal,
      message: strings.t('shell.quit.answersUnconfirmed'),
      buttons: [strings.t('shell.quit.cancel'), strings.t('shell.quit.leaveAnyway')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }),
  );
  return result.response === 1;
}

/** The page of Koda ended again and again (L01 §6). The agents work on behind it. */
export async function askOpenAgain(strings: MainStrings): Promise<'open' | 'quit'> {
  const result = await nativeDialog(() =>
    dialog.showMessageBox({
      type: 'error',
      message: strings.t('shell.windowFailed.title'),
      detail: strings.t('shell.windowFailed.detail'),
      buttons: [strings.t('shell.windowFailed.open'), strings.t('shell.windowFailed.quit')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }),
  );
  return result.response === 1 ? 'quit' : 'open';
}

/** The three-button quit dialog of L01 §5.5. */
export async function askQuit(strings: MainStrings): Promise<QuitAnswer> {
  const result = await nativeDialog(() =>
    dialog.showMessageBox({
      type: 'question',
      message: strings.t('shell.quit.title'),
      detail: strings.t('shell.quit.detail'),
      buttons: QUIT_BUTTONS.map((b) => strings.t(b.key)),
      defaultId: 0,
      cancelId: QUIT_BUTTONS.length - 1,
      noLink: true,
    }),
  );
  return QUIT_BUTTONS[result.response]?.answer ?? 'cancel';
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
