/** Egress proxy (L09 §5.11): the only network path of sandboxed processes. */
import { randomBytes } from 'node:crypto';
import type { TokenSource } from './ports';

export type * from './ports';
export { createEgressProxy, type EgressProxyDeps } from './server';
export { createDialer, isDeniedAddress, ownAddresses } from './dialer';
export { createBrowserEgress, type BrowserEgressDeps } from './browser';
export { createBrowserDialer } from './browser-dialer';
export { createPinnedDownload, type PinnedDownload } from './download';
export { trackOwnPorts, type OwnPorts } from './own-ports';

/** 16 random bytes as base64url: a listener credential nobody can guess or derive. */
export const randomToken: TokenSource = () => randomBytes(16).toString('base64url');
