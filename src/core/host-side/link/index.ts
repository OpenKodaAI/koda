/** The host's end of the link with its desktop (L24b §5.14). */
export { linkServices } from './hello';
export { listenForDesktop, type LinkListener } from './listener';
export { localWays } from './local-way';
export type * from './ports';
export { createHostLinkServer, type HostLinkDeps, type HostLinkServer } from './service';
export { createLinkState, type LinkState } from './state';
