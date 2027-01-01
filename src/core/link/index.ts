/** The connection between two Cores (L24b §5.14): what the desktop and a host have in common. */
export {
  challengeDesktop,
  challengeHost,
  type ChallengeEnd,
  type ChallengeSide,
} from './challenge';
export { openChannel, PING_MS, SILENT_MS, type LinkChannel } from './channel';
export { BadAnswer, linkClient, type LinkCallContext, type LinkClient } from './client';
export { serveLink } from './server';
export { linkRouter, type LinkCaller, type LinkServices } from './services';
export { LINK_CLOSE, WIRE_BYTES, wireOf, type Wire } from './wire';
export { compatibilityOf } from './version';
export { localWayName } from './local-way';
