import { v1 } from '../rpc/system';
import { homeContract } from './home';
import { hostlinkContract } from './hostlink';

/**
 * The contract of the link between two Cores (L24b §3.2). It is not part of the contract of a
 * client: the desktop serves `home` to one host, and a host serves the rest to one desktop.
 */
export const hostServesContract = { system: { v1 }, hostlink: hostlinkContract };
export const desktopServesContract = { home: homeContract };

export * from './automations';
export * from './challenge';
export * from './commands';
export * from './history';
export * from './meta';
export * from './policy';
export * from './run-bundle';
export * from './shared';
export * from './usage';
export {
  MirroredEventSchema,
  RunHeaderSchema,
  type MirroredEvent,
  type RunHeader,
} from './hostlink-runs';
export { homeContract, hostlinkContract };
