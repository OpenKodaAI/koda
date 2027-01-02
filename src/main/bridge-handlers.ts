import { Buffer } from 'node:buffer';
import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { createVaultAnchorHandlers, type AnchorKeychain } from './bridge/vault-anchor';
import { NO_COMPUTER, type ComputerHandlers } from './computer/handlers';
import type { MainClock } from './crash-history';
import type { DeskHandlers } from './desk-handlers';
import type { ReleaseHandlers } from './release-handlers';
import type { MicrophoneAccess } from './microphone';
import type { OsPermissions } from './permissions/permissions';
import type { MainStrings } from './strings';
import type { Tray } from './tray/tray';

/** What main's side of the bridge needs from Electron (`electron-host.ts` in production). */
export interface HostApi {
  readLegacySettings?(): Promise<BridgeResult<'legacy.readUiSettings'>>;
  openExternal(url: string): Promise<void>;
  showItemInFolder(path: string): void;
  openPath(path: string): Promise<string>;
  trashItem(path: string): Promise<void>;
  vault: {
    backend(): string;
    asyncAvailable(): Promise<boolean>;
    encrypt(plain: string): Promise<Buffer>;
    decrypt(wrapped: Buffer): Promise<string>;
  };
  pickFolder(options: { title?: string; defaultPath?: string }): Promise<string | null>;
  pickFiles(options: {
    title?: string;
    multiple: boolean;
    extensions?: string[];
  }): Promise<string[]>;
  pickSave(options: {
    title?: string;
    defaultName?: string;
    extensions?: string[];
  }): Promise<string | null>;
  confirm(options: { title: string; detail: string; yes: string; no: string }): Promise<boolean>;
  clipboard: { read(): Promise<string> | string; write(text: string): void; clear(): void };
  setLoginItem(openAtLogin: boolean): { ok: boolean; method: string };
  /** `null` where the platform's mechanism cannot be read (L29 tracks). */
  getLoginItem(): boolean | null;
  removeLoginItem(): { ok: boolean; method: string };
  setThemeSource(source: 'system' | 'light' | 'dark'): void;
  environment(): { systemLanguages: string[]; reducedMotion: boolean };
  appMetrics(): BridgeResult<'os.appMetrics'>;
  microphone: MicrophoneAccess;
}

type Handlers = {
  [M in CoreToMainMethod]: (params: BridgeParams<M>) => Promise<BridgeResult<M>>;
};

const OK = { ok: true } as const;
/** No credential is longer, and an expression is never run over more. */
const MATCH_LIMIT = 8_192;

/**
 * Main's answers to every M1 Core → main call (L01 §3.6). Params arrive validated by the
 * supervisor. Secrets (keys, clipboard values) are never logged or kept.
 */
export function createBridgeHandlers(deps: {
  host: HostApi;
  clock: MainClock;
  strings: MainStrings;
  /** Notifications, the badge, idle time and wake timers (`desk.ts`). */
  desk?: DeskHandlers | undefined;
  /** Made when the app is ready. A process without a window has none. */
  tray?: (() => Tray | undefined) | undefined;
  /** Desktop use and the global shortcuts (`computer/`). */
  computer?: ComputerHandlers | undefined;
  /** Made when the app is ready (`permissions/`). A process without a window has none. */
  permissions?: (() => OsPermissions | undefined) | undefined;
  /** The updater and the crash reports (L29). */
  release?: Partial<ReleaseHandlers> | undefined;
  /** macOS only, with the `koda-keychain` addon loaded (L03 §5.14). */
  anchorKeychain?: AnchorKeychain | undefined;
}): (method: CoreToMainMethod, params: unknown) => Promise<unknown> {
  const { host, strings } = deps;
  const title = (key: string | undefined) => (key ? strings.t(key) : undefined);
  let cancelClipboardClear: (() => void) | undefined;

  const handlers: Handlers = {
    async 'vault.backend'() {
      return { backend: host.vault.backend(), asyncAvailable: await host.vault.asyncAvailable() };
    },
    async 'vault.wrap'({ key }) {
      try {
        return { wrapped: (await host.vault.encrypt(key)).toString('base64') };
      } catch {
        throw new KodaError('vault.unreadable', { detail: 'wrap failed' });
      }
    },
    async 'vault.unwrap'({ wrapped }) {
      try {
        return { key: await host.vault.decrypt(Buffer.from(wrapped, 'base64')) };
      } catch {
        throw new KodaError('vault.unreadable', { detail: 'unwrap failed' });
      }
    },
    'legacy.readUiSettings': () => host.readLegacySettings?.() ?? Promise.resolve(null),
    async 'os.pickFolder'(params) {
      const options = { title: title(params.titleKey), defaultPath: params.defaultPath };
      return { path: await host.pickFolder(dropUndefined(options)) };
    },
    async 'os.pickFiles'(params) {
      const options = {
        title: title(params.titleKey),
        multiple: params.multiple ?? false,
        extensions: params.extensions,
      };
      return { paths: await host.pickFiles(dropUndefined(options)) };
    },
    async 'os.pickSave'(params) {
      const options = {
        title: title(params.titleKey),
        defaultName: params.defaultName,
        extensions: params.extensions,
      };
      return { path: await host.pickSave(dropUndefined(options)) };
    },
    async 'os.openExternal'({ url, source }) {
      // L03 §5.12: main re-checks what the Core already checked; nothing else is ever opened.
      if (!isOpenableExternalUrl(url, source)) throw new KodaError('net.blocked_scheme');
      await host.openExternal(url);
      return OK;
    },
    'os.environment': () => Promise.resolve(host.environment()),
    'os.showItemInFolder'({ path }) {
      host.showItemInFolder(path);
      return Promise.resolve(OK);
    },
    async 'os.openPath'({ path }) {
      const error = await host.openPath(path).catch(nativeFailure);
      if (error) nativeFailure();
      return OK;
    },
    async 'os.trashItem'({ path }) {
      await host.trashItem(path).catch(nativeFailure);
      return OK;
    },
    async 'os.confirm'(params) {
      const confirmed = await host.confirm({
        title: strings.t(params.titleKey, params.params),
        detail: strings.t(params.detailKey, params.params),
        yes: strings.t('shell.confirm.yes'),
        no: strings.t('shell.confirm.no'),
      });
      return { confirmed };
    },
    'os.clipboardWriteSecret'({ value, clearAfterMs }) {
      cancelClipboardClear?.();
      host.clipboard.write(value);
      cancelClipboardClear = deps.clock.setTimer(clearAfterMs, () => {
        cancelClipboardClear = undefined;
        // Only our own value is cleared; something copied since then stays.
        void Promise.resolve(host.clipboard.read()).then((current) => {
          if (current === value) host.clipboard.clear();
        });
      });
      return Promise.resolve(OK);
    },
    async 'os.clipboardMatch'({ shape }) {
      const text = (await host.clipboard.read()).trim();
      const fits = text.length <= MATCH_LIMIT && new RegExp(`^(?:${shape})$`).test(text);
      return { text: fits ? text : null };
    },
    'os.setLoginItem': ({ openAtLogin }) => Promise.resolve(host.setLoginItem(openAtLogin)),
    'os.getLoginItem': () => Promise.resolve({ openAtLogin: host.getLoginItem() }),
    'os.setThemeSource'({ source }) {
      host.setThemeSource(source);
      return Promise.resolve(OK);
    },
    'loginItem.remove': () => Promise.resolve(host.removeLoginItem()),
    // Without a Keychain the answer is `unsupported`, and the Core keeps the anchor (L03 §5.14).
    ...createVaultAnchorHandlers(deps.anchorKeychain),
    'os.appMetrics': () => Promise.resolve(host.appMetrics()),
    async 'os.microphone'({ action }) {
      const { microphone } = host;
      // On macOS the guide stands beside the page and points at the switch.
      const guide = deps.permissions?.();
      const open = () => guide?.microphoneSettings() ?? microphone.openSettings();
      const openedSettings = action === 'settings' && (await open());
      const state = action === 'ask' ? await microphone.ask() : microphone.state();
      return { state, openedSettings };
    },
    'os.permissions.read': (params) =>
      deps.permissions?.()?.handlers['os.permissions.read'](params) ??
      Promise.resolve({ items: [] }),
    'os.permissions.request': (params) =>
      deps.permissions?.()?.handlers['os.permissions.request'](params) ??
      Promise.resolve({ outcome: 'unavailable' }),
    'tray.setState': (state) =>
      deps.tray?.()?.handlers['tray.setState'](state) ?? notYet('tray.setState'),
    ...(deps.desk ?? NO_DESK),
    ...(deps.computer ?? NO_COMPUTER),
    ...NO_RELEASE,
    ...deps.release,
  };

  return (method, params) => {
    const handler = handlers[method] as (params: unknown) => Promise<unknown>;
    return handler(params);
  };
}

/** A process that gave no desk has drawn nothing and armed nothing. */
const NO_DESK: DeskHandlers = {
  'os.idleTime': () => notYet('os.idleTime'),
  'os.setBadge': () => notYet('os.setBadge'),
  'notify.show': () => notYet('notify.show'),
  'notify.withdraw': () => notYet('notify.withdraw'),
  'power.scheduleWake': () => notYet('power.scheduleWake'),
  'power.cancelWake': () => notYet('power.cancelWake'),
  'power.cancelAllWakes': () => Promise.resolve({ ok: true, removed: 0 }),
};

const NO_RELEASE: ReleaseHandlers = {
  'update.check': () => notYet('update.check'),
  'update.download': () => notYet('update.download'),
  'update.install': () => notYet('update.install'),
  'update.openDownloadPage': () => notYet('update.openDownloadPage'),
  'update.recovery': () => notYet('update.recovery'),
  'update.goBack': () => notYet('update.goBack'),
  'crash.uploadStatus': () => notYet('crash.uploadStatus'),
};

// Electron includes local paths in both rejected promises and openPath's error string.
function nativeFailure(): never {
  throw new KodaError('artifact.path_forbidden');
}

function notYet(method: CoreToMainMethod): Promise<never> {
  return Promise.reject(new KodaError('core.internal', { detail: `${method} is not built yet` }));
}

function dropUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}
