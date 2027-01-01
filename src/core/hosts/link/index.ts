/** The desktop's end of the links with the Cores of hosts (L24b §4.4, §5.14, §5.28). */
export type * from './ports';
export { greet, type GreetingDeps } from './greeting';
export type { CoreMeeting } from './core-link';
export { createCoreLinks, type CoreLinkService } from './service';
export { page, RECONNECT_ORDER } from './steps';
export { createSyncRows, type SyncRow, type SyncRows } from './sync-row';
export { CORE_LINK_STATES, type CoreLinkState } from './table';
export { openLocalWay, type LocalWay } from './local-way';
