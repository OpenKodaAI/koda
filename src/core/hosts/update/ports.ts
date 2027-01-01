import type { WriteTx } from '../../db';
import type { Logger } from '../../kernel';
import type { HostInstaller, InstallHost } from '../install';
import type { HostJobs } from '../jobs';
import type { CoreLinkService } from '../link';
import type { HostConnections, HostLink } from '../ports';
import type { RecordDeps } from '../registry/records';

/** What the life of the Core of a host needs from the rest (L24b §5.13, §5.22). */
export interface CoreUpdateDeps extends RecordDeps {
  logger: Logger;
  /** Shared with the runtimes of a host: `hosts.job` watches both. */
  jobs: HostJobs;
  /** The version of this desktop. A namespace runs exactly that one (L24b §5.13). */
  version: string;
  installer: Pick<
    HostInstaller,
    'ensureCore' | 'runsOnOwnNode' | 'placeKey' | 'stopCore' | 'recordVersion' | 'pruneCores'
  >;
  /** The host as the installer sees it. `host.unsupported_platform` without a build for it. */
  open(link: HostLink, signal: AbortSignal): Promise<InstallHost>;
  /** Starts this version of the Core, and returns when it answers on its socket or its port. */
  start(link: HostLink, version: string, signal: AbortSignal): Promise<void>;
  links: Pick<HostConnections, 'current' | 'need' | 'onStatus'>;
  cores: Pick<CoreLinkService, 'current' | 'frozen' | 'status' | 'onStatus' | 'renew'>;
  /** A new key for the link. */
  issueKey(hostId: string): Uint8Array;
  /** What the host can do is asked again after an update (L24b §5.8). */
  probe(hostId: string): Promise<void>;
  /** Whether anything waits for the Core of the host. */
  wanted(hostId: string): boolean;
  /** False in safe mode: then nothing is done that no person asked for (L01 §5.3). */
  automatic: boolean;
}

export type Move = (tx: WriteTx) => void;
