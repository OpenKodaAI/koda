import type { OsPermission } from '@koda/contracts/views/permissions';

/**
 * What the person does on a page of System Settings. Two kinds of page exist, and they work
 * differently: a list that takes an app from outside, and a list of the apps that asked before.
 * From macOS 27.3 on, the first kind takes no drag any more, only its own + button.
 */
export type Way = 'drag' | 'add' | 'switch';

/** The name of a page, as a key of the words. Null where nobody could check its translation. */
export type PaneName =
  | 'accessibility'
  | 'deviceControl'
  | 'override'
  | 'screenRecording'
  | 'screenAndAudio'
  | 'microphone'
  | 'notifications'
  | 'files'
  | 'localNetwork'
  | 'loginItems'
  | 'loginItemsAndExtensions';

export interface Pane {
  way: Way;
  name: PaneName;
  /** The first one that opens counts. */
  urls: readonly string[];
}

/** "27.3.1" → 27.3 and "15" → 15, as major and minor. */
export function macVersion(text: string): { major: number; minor: number } {
  const [major = 0, minor = 0] = text.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return { major, minor };
}

const SCHEME = 'x-apple.systempreferences:';
/**
 * The older address first: two people saw it lead to the right list on macOS 27.3, and one saw the
 * newer one do nothing in its last test version. macOS never says that a page was not found.
 */
const privacy = (anchor: string) => [
  `${SCHEME}com.apple.preference.security?${anchor}`,
  `${SCHEME}com.apple.settings.PrivacySecurity.extension?${anchor}`,
];

/**
 * The page of a permission (checked against macOS 13 to 27.3 on 2 January 2027, sources in
 * `docs/spec/16-permissions.md` §7).
 */
export function paneOf(kind: OsPermission, version: string, bundleId: string): Pane {
  const { major, minor } = macVersion(version);
  const closed = major > 27 || (major === 27 && minor >= 3);
  const list: Way = closed ? 'add' : 'drag';
  switch (kind) {
    case 'accessibility':
      return {
        way: list,
        name: closed ? 'override' : major === 27 ? 'deviceControl' : 'accessibility',
        urls: privacy('Privacy_Accessibility'),
      };
    case 'screen':
      return {
        way: list,
        name: major >= 14 ? 'screenAndAudio' : 'screenRecording',
        urls: privacy('Privacy_ScreenCapture'),
      };
    case 'microphone':
      return { way: 'switch', name: 'microphone', urls: privacy('Privacy_Microphone') };
    case 'files':
      return { way: 'switch', name: 'files', urls: privacy('Privacy_FilesAndFolders') };
    case 'localNetwork':
      return { way: 'switch', name: 'localNetwork', urls: privacy('Privacy_LocalNetwork') };
    case 'notifications':
      return {
        way: 'switch',
        name: 'notifications',
        urls: [`${SCHEME}com.apple.Notifications-Settings.extension?id=${bundleId}`],
      };
    case 'loginItem':
      return {
        way: 'switch',
        name: major >= 15 ? 'loginItemsAndExtensions' : 'loginItems',
        urls: [`${SCHEME}com.apple.LoginItems-Settings.extension`],
      };
  }
}
