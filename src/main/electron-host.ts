import { availableParallelism } from 'node:os';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  nativeTheme,
  net,
  safeStorage,
  shell,
  systemPreferences,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import { createAppMetrics } from './app-metrics';
import { nativeDialog } from './computer/native-dialogs';
import { realMainClock } from './crash-history';
import { readLegacySettings } from './legacy/client';
import { loginItem } from './login-item/electron';
import { createMicrophone } from './microphone';
import type { HostApi } from './bridge-handlers';

function filters(extensions: string[] | undefined) {
  return extensions?.length ? [{ name: extensions.join(', '), extensions }] : [];
}

async function openDialog(options: OpenDialogOptions): Promise<string[]> {
  const parent = BrowserWindow.getFocusedWindow();
  const result = await nativeDialog(() =>
    parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options),
  );
  return result.canceled ? [] : result.filePaths;
}

/** `HostApi` over Electron (the production side of every M1 Core → main call). */
export function electronHost(): HostApi {
  return {
    readLegacySettings: () => readLegacySettings(app.getPath('userData'), realMainClock),
    openExternal: (url) => shell.openExternal(url),
    openPath: (path) => shell.openPath(path),
    trashItem: (path) => shell.trashItem(path),
    showItemInFolder: (path) => shell.showItemInFolder(path),
    vault: {
      backend() {
        if (process.platform === 'linux') return safeStorage.getSelectedStorageBackend();
        return process.platform === 'darwin' ? 'keychain' : 'dpapi';
      },
      asyncAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptStringAsync(plain),
      async decrypt(wrapped) {
        return (await safeStorage.decryptStringAsync(wrapped)).result;
      },
    },
    async pickFolder({ title, defaultPath }) {
      const paths = await openDialog({
        properties: ['openDirectory', 'createDirectory'],
        ...(title ? { title } : {}),
        ...(defaultPath ? { defaultPath } : {}),
      });
      return paths[0] ?? null;
    },
    pickFiles: ({ title, multiple, extensions }) =>
      openDialog({
        properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: filters(extensions),
        ...(title ? { title } : {}),
      }),
    async pickSave({ title, defaultName, extensions }) {
      const options: SaveDialogOptions = {
        filters: filters(extensions),
        ...(title ? { title } : {}),
        ...(defaultName ? { defaultPath: defaultName } : {}),
      };
      const parent = BrowserWindow.getFocusedWindow();
      const result = await nativeDialog(() =>
        parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options),
      );
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    async confirm({ title, detail, yes, no }) {
      const options = {
        type: 'question' as const,
        message: title,
        detail,
        buttons: [yes, no],
        defaultId: 1,
        cancelId: 1,
      };
      const parent = BrowserWindow.getFocusedWindow();
      const result = await nativeDialog(() =>
        parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options),
      );
      return result.response === 0;
    },
    clipboard: {
      read: () => clipboard.readText(),
      write: (text) => clipboard.writeText(text),
      clear: () => clipboard.clear(),
    },
    setLoginItem: (openAtLogin) => loginItem().set(openAtLogin),
    getLoginItem: () => loginItem().on(),
    removeLoginItem: () => loginItem().remove(),
    setThemeSource(source) {
      nativeTheme.themeSource = source;
    },
    environment: () => ({
      systemLanguages: app.getPreferredSystemLanguages().slice(0, 32),
      reducedMotion: systemPreferences.getAnimationSettings().prefersReducedMotion,
    }),
    appMetrics: createAppMetrics({
      clock: realMainClock,
      cores: availableParallelism(),
      read: () =>
        app.getAppMetrics().map(({ pid, type, creationTime, cpu, memory }) => ({
          pid,
          type,
          creationTime,
          cpuSeconds: cpu.cumulativeCPUUsage,
          workingSetKib: memory.workingSetSize,
        })),
      online: () => net.isOnline(),
    }),
    microphone: createMicrophone({
      platform: process.platform,
      status: () => systemPreferences.getMediaAccessStatus('microphone'),
      ask: () => systemPreferences.askForMediaAccess('microphone'),
      openSettings: (url) => shell.openExternal(url),
    }),
  };
}
