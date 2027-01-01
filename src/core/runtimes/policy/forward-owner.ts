import { posix, win32 } from 'node:path';
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../../kernel';
import type { ExternalStart } from '../ports';
import type { ForwardChannel } from './ports';
import { kindOf } from './requests';

export interface ForwardOwner {
  start: ExternalStart;
  channel: ForwardChannel;
  processId: string;
  namespace: string;
  /** The supervisor resolves current process and consent authority, including before spawn. */
  owner(): ForwardChannel | null;
}

export const blocked = () => new KodaError('runtime.blocked_by_policy');
const claimed = new WeakSet<ForwardChannel>();

function validTarget(start: ExternalStart) {
  const target = start.workspace.target;
  return (
    start.drive === 'ssh-channel' &&
    start.bridge === null &&
    target.kind === 'host' &&
    target.hostId === start.hostId &&
    isId('hst', start.hostId) &&
    start.hostId !== 'hst_local' &&
    isId('ses', start.sessionId) &&
    isId('agt', start.agentId)
  );
}

function verifiedFor(start: ExternalStart, mediation: ForwardChannel['mediation']) {
  const runtime = kindOf(start);
  if (runtime === 'claude-cli') return mediation === 'helper' || mediation === 'none';
  return mediation === (runtime === 'acp' ? 'acp' : 'handler');
}

type Path = typeof posix;
const plain = (path: Path, value: string) =>
  typeof value === 'string' &&
  path.isAbsolute(value) &&
  (path !== win32 || /^[a-z]:\\/i.test(value)) &&
  path.normalize(value) === value &&
  !['\0', '\r', '\n'].some((character) => value.includes(character)) &&
  value.length <= 4000;

function runDirectory(
  start: ExternalStart,
  { runRoot: root, socketPath }: ForwardChannel,
  processId: string,
) {
  const path = start.workspace.platform === 'win32' ? win32 : posix;
  if (!plain(path, root) || (typeof socketPath === 'string' && !plain(path, socketPath)))
    throw blocked();
  const dir = path.join(root, 'rts', processId);
  return {
    socketPath: socketPath === undefined ? path.join(dir, 'bridge.sock') : socketPath,
    tokenFile: path.join(dir, 'bridge.token'),
  };
}

export function claimForward(d: ForwardOwner) {
  const { start, channel, processId, namespace } = d;
  const { hostId, runRoot, socketPath, helper, mediation, signal } = channel;
  const {
    sessionId,
    agentId,
    credentialId,
    installation,
    permissionMode,
    workspace,
    signal: stop,
  } = start;
  const lifetime = AbortSignal.any([signal, stop]);
  function authorized() {
    try {
      return !lifetime.aborted && d.owner() === channel;
    } catch {
      return false;
    }
  }
  function bound() {
    return (
      authorized() &&
      channel.start === start &&
      start.hostId === hostId &&
      channel.hostId === hostId &&
      channel.processId === processId &&
      channel.namespace === namespace &&
      channel.runRoot === runRoot &&
      channel.socketPath === socketPath &&
      channel.helper === helper &&
      channel.mediation === mediation &&
      channel.signal === signal
    );
  }
  function current() {
    return (
      bound() &&
      validTarget(start) &&
      start.sessionId === sessionId &&
      start.agentId === agentId &&
      start.credentialId === credentialId &&
      start.installation === installation &&
      start.permissionMode === permissionMode &&
      start.workspace === workspace &&
      start.signal === stop
    );
  }
  if (
    !isId('prc', processId) ||
    !/^[a-z0-9]{26}$/i.test(namespace) ||
    typeof helper !== 'boolean' ||
    !verifiedFor(start, mediation) ||
    claimed.has(channel) ||
    channel.reservation !== null ||
    !current()
  )
    throw blocked();
  const paths = runDirectory(start, channel, processId);
  claimed.add(channel);
  return { ...paths, current, lifetime, hostId, helper, mediation };
}
