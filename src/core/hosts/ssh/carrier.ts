import type { SFTPWrapper } from 'ssh2';
import type { ExecOptions, HostChannel, HostLink } from '../ports';
import type { ShownKey } from './connection';

/** The file transfer session as `ssh2` has it. Only its type leaves this folder. */
export type SftpSession = SFTPWrapper;

/** One connection to a host after its key and its login, whichever client made it (L24b §5.2). */
export interface Carrier extends Pick<HostLink, 'server' | 'dial' | 'listen'> {
  readonly key: ShownKey;
  readonly closed: Promise<void>;
  isOpen(): boolean;
  end(): void;
  /** Resolves when the host has opened the session. `ended` follows once it is over. */
  start(
    command: string,
    options: Pick<ExecOptions, 'pty' | 'forwardAgent'>,
    ended: () => void,
  ): Promise<HostChannel>;
  sftp(ended: () => void): Promise<SftpSession>;
}
