export { createDesktopHost, type DesktopInbox, type MainBridge } from './host';
export type { DriverPort } from './port';
export { createDesktopPlatform, supportOf } from './platform';
export type { PortalTokens } from './portal';
export { createWaylandChoice } from './wayland';

/** The id of L26 §5.4. Main stops by itself when it fires (L23 §5.7). */
export const STOP_SHORTCUT_ID = 'stop-computer-use';
