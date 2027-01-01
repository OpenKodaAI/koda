import {
  globalShortcut,
  MessageChannelMain,
  screen,
  shell,
  systemPreferences,
  type MessagePortMain,
  type WebContents,
} from 'electron';
import { KodaError } from '@koda/contracts/errors';
import { realMainClock } from '../crash-history';
import type { MainStrings } from '../strings';
import { killBrowser } from './browsers';
import { createComputer, type Computer, type ComputerDeps } from './computer';
import { toDriverBox } from './displays';
import { contentsOf, openSurface } from './electron-surface';
import { forkDriver } from './fork-driver';
import { MARK_PAGE, PANEL_PAGE, SIGN_PAGE } from './page';
import { currentDisplays, nativeDisplay, screens, space, watchDisplays } from './screens';
import { PANEL_WORDS_CHANNEL } from './surface';
import { computerText, shownKeys, WordsRequestSchema } from './words';
import { readWindows, watchWindows } from './watch-windows';

export type { Computer } from './computer';
export type { ComputerHandlers } from './handlers';
export { NO_COMPUTER } from './handlers';
export { isSurface } from './electron-surface';
export { nativeDialog } from './native-dialogs';

/** The size of the mark of the self-test. */
const MARK = 24;

/** A window on Wayland does not know where it is (L23 §5.4). */
const located = !(
  process.platform === 'linux' &&
  (process.env['WAYLAND_DISPLAY'] || process.env['XDG_SESSION_TYPE'] === 'wayland')
);

const permissions: ComputerDeps<MessagePortMain>['permissions'] = {
  platform: process.platform,
  screen: () => systemPreferences.getMediaAccessStatus('screen'),
  accessibility: () => systemPreferences.isTrustedAccessibilityClient(false),
  askScreen: () => screens.shots({ widthPx: 1, heightPx: 1 }),
  askAccessibility: () => void systemPreferences.isTrustedAccessibilityClient(true),
  openSettings: (url) => shell.openExternal(url),
};

/** The desktop half of computer use over Electron (L23). Call it once the app is ready. */
export function createDesktopComputer(options: {
  strings: MainStrings;
  toCore: ComputerDeps<MessagePortMain>['toCore'];
  tellCore: ComputerDeps<MessagePortMain>['tellCore'];
  /** Hands the page of the panel a port as `local-desktop`. */
  requestPort(contents: WebContents): void;
  log(message: string): void;
}): Computer {
  const { strings } = options;
  const text = (key: string, params?: Record<string, string>) =>
    computerText(strings, key, params) ?? '';

  const computer = createComputer<MessagePortMain>({
    clock: realMainClock,
    fork: forkDriver,
    channel() {
      const { port1, port2 } = new MessageChannelMain();
      return { core: port1, driver: port2 };
    },
    toCore: options.toCore,
    tellCore: options.tellCore,
    shortcuts: globalShortcut,
    windows: () =>
      readWindows({
        located,
        displays: screen.getAllDisplays().map(({ bounds }) => toDriverBox(space, bounds)),
        toDriver: (box) => toDriverBox(space, box),
      }),
    displays: currentDisplays,
    screens,
    sign: {
      open: (box) => openSurface({ box, page: SIGN_PAGE, preload: 'computer-indicator' }),
      displayBox: (id) => nativeDisplay(id)?.bounds,
      text,
      passesClicks: process.platform !== 'linux',
    },
    shownKeys: (accelerator) => shownKeys(accelerator, process.platform),
    panel: {
      open: (box) => {
        const surface = openSurface({ box, page: PANEL_PAGE, preload: 'computer-panel' });
        contentsOf(surface)?.ipc.handle(PANEL_WORDS_CHANNEL, (_event, raw: unknown) => {
          const wanted = WordsRequestSchema.safeParse(raw);
          return wanted.success
            ? wanted.data.map(({ key, params }) => computerText(strings, key, params))
            : [];
        });
        return surface;
      },
      workArea: (id) => nativeDisplay(id)?.workArea,
      pointer: () => screen.getCursorScreenPoint(),
      connect(surface) {
        const contents = contentsOf(surface);
        if (contents && !contents.isDestroyed()) options.requestPort(contents);
      },
    },
    async mark(displayId) {
      const display = nativeDisplay(displayId);
      if (!display) throw new KodaError('computer.capture_timeout');
      const { x, y } = display.bounds;
      const surface = openSurface({
        box: { x, y, width: MARK, height: MARK },
        page: MARK_PAGE,
        secret: false,
      });
      await surface.ready;
      surface.show();
      return () => surface.close();
    },
    permissions,
    killBrowser,
    log: options.log,
  });

  watchWindows(() => computer.windowsChanged());
  watchDisplays(() => computer.displaysChanged());
  return computer;
}
