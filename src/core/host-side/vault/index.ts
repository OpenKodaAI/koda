/** The vault of a host that runs automations on its own (L03 §5.1.1, L24b §5.33.3). */
export { posixGuard, windowsGuard } from './guard';
export type * from './ports';
export { createHostVault } from './vault';
