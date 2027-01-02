import { accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import {
  app,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  systemPreferences,
  utilityProcess,
  type NativeImage,
} from 'electron';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { loginItem } from '../login-item/electron';
import { screens } from '../computer/screens';
import { realMainClock } from '../crash-history';
import type { MicrophoneAccess } from '../microphone';
import type { MainStrings } from '../strings';
import { guideAddon } from './addon';
import { bundleOf } from './bundle';
import { createGuide } from './guide';
import { createOsPermissions, type OsPermissions } from './permissions';
import { lookInto, touchNetwork } from './system';
import { openGuideWindow } from './window';

export type { OsPermissions, PermissionHandlers } from './permissions';

/** Of the picture under the pointer, in points. */
const ICON = 64;
const ANSWER_MS = 5_000;

/** Asks a process that starts for this whether macOS shows the screen to a new Koda. */
function screenNow(addon: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = utilityProcess.fork(join(import.meta.dirname, 'screen-check.js'), [addon], {
      serviceName: 'Koda Permission Check',
      stdio: 'ignore',
      env: selectBaseEnvironment(process.env, process.platform, []),
    });
    let answered = false;
    const answer = (allowed: boolean) => {
      if (answered) return;
      answered = true;
      cancel();
      child.kill();
      resolve(allowed);
    };
    const cancel = realMainClock.setTimer(ANSWER_MS, () => answer(false));
    child.once('message', (message: unknown) =>
      answer((message as { allowed?: unknown } | null)?.allowed === true),
    );
    child.once('exit', () => answer(false));
  });
}

const writable = (folder: string) => {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/** The permissions of the system over Electron (L26 §5.14). Call it once the app is ready. */
export function createDesktopPermissions(options: {
  strings: MainStrings;
  microphone: MicrophoneAccess;
  rendererDir: string;
  devServerUrl: string | undefined;
  changed(): void;
  focusKoda(): void;
  /** Ends the work in order and starts Koda again, after a move to Applications with `move`. */
  restart(move: boolean): void;
  log(message: string): void;
}): OsPermissions {
  const { platform } = process;
  const bundle = () =>
    bundleOf({ executable: app.getPath('exe'), packaged: app.isPackaged, writable });
  const addon = guideAddon(
    app.isPackaged
      ? [join(process.resourcesPath, 'resources')]
      : [join(import.meta.dirname, `../helpers/${platform}-${process.arch}`)],
    platform,
  );
  const addonFile = addon?.file;
  let icon: NativeImage = nativeImage.createEmpty();
  const loadIcon = async () => {
    if (icon.isEmpty()) {
      const { path } = bundle();
      const size = { width: 2 * ICON, height: 2 * ICON };
      icon = await nativeImage
        .createThumbnailFromPath(path, size)
        .catch(() => app.getFileIcon(path, { size: 'normal' }));
    }
    return icon.toDataURL();
  };

  return createOsPermissions({
    system: {
      platform,
      screen: () => systemPreferences.getMediaAccessStatus('screen'),
      screenNow: addonFile === undefined ? undefined : () => screenNow(addonFile),
      accessibility: () => systemPreferences.isTrustedAccessibilityClient(false),
      microphone: options.microphone,
      loginItem() {
        const { status } = app.getLoginItemSettings({ type: 'mainAppService' });
        if (status === 'requires-approval') return 'blocked';
        const on = loginItem().on();
        return on === null ? null : on ? 'on' : 'off';
      },
      folders: () =>
        lookInto((['desktop', 'documents', 'downloads'] as const).map((name) => app.getPath(name))),
      touchNetwork: () => touchNetwork(),
    },
    openNotifications: () =>
      shell.openExternal('ms-settings:notifications').then(
        () => true,
        () => false,
      ),
    changed: options.changed,
    restart: () => options.restart(false),
    guide: (sources) =>
      createGuide({
        clock: realMainClock,
        version: process.getSystemVersion(),
        bundleId: 'dev.koda.app',
        bundle,
        icon: loadIcon,
        look: () => ({
          locale: options.strings.locale,
          theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
          still: systemPreferences.getAnimationSettings().prefersReducedMotion,
        }),
        watched: sources.watched,
        given: sources.given,
        needsRestart: (kind) => kind === 'screen' && sources.screenLater(),
        register(kind) {
          if (kind === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
          if (kind === 'screen')
            void screens.shots({ widthPx: 1, heightPx: 1 }).catch(() => undefined);
        },
        openUrl: (url) => shell.openExternal(url),
        settings: () => addon?.settings(),
        areas: () => screen.getAllDisplays().map(({ workArea }) => workArea),
        fallback: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
        window: (events) =>
          openGuideWindow({
            rendererDir: options.rendererDir,
            devServerUrl: options.devServerUrl,
            icon: () => icon.resize({ width: ICON, height: ICON }),
            events,
            log: options.log,
          }),
        finder: (path) => shell.showItemInFolder(path),
        focusKoda: options.focusKoda,
        changed: options.changed,
        restart: () => options.restart(false),
        move: () => options.restart(true),
      }),
  });
}
