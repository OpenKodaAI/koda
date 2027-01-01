/** The browser and the screen of a host, for the runs of its desktop (L23 §5.11). */
export type { StartChild } from './child';
export { createHostDesk } from './desk';
export { atConsole, createMacDesk } from './desk-mac';
export { createWindowsDesk } from './desk-windows';
export { createDisplayLook, type UserScreen } from './display';
export { environmentsOfUser } from './environments';
export { createFillStore, type FillStore, type SentFill } from './fills';
export { createHostScreen } from './screen';
export type * from './ports';
export { createHostVault } from './vault';
