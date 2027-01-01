/** Links to hosts over SSH. Nothing outside this folder uses `ssh2` (L24b §5.1, R4462). */
export { createAttempts, type AttemptDeps, type Attempts, type Stage } from './attempt';
export type { LinkNote, LinkPatch, LinkRecords } from './entry';
export { asFailure, LinkFailure, type NeedReason } from './failure';
export type { SftpSession } from './carrier';
export { hostStatusOf } from './link-state';
export { openLocalPort, remoteAddress, toLocalPort, type LocalPort } from './local-port';
export type { AskPerson, LoginQuestion } from './login';
export { createConnections, UNUSED_MS, type AskAbout, type ConnectionManager } from './manager';
export { withOneLink } from './one-off';
export { MAX_JUMPS, routeOf, wayTo } from './route';
export { commandHash, type Hop, type Target } from './target';
export type { LocalTerminal, OpenTerminal } from './system';
export type { CheckedKey, KeyCheck } from './trust';
export { systemDialer, type Dialer, type ProxyRunner } from './transport';
