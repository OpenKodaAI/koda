import type { Clock } from '../../../kernel';
import type { SpawnedProcess } from '../../../processes';
import type { HostRecord } from '../../record';
import { TIMES, type ShownKey } from '../connection';
import { LinkFailure, unreachable } from '../failure';
import type { AskPerson } from '../login';
import { openFolder, type Folder } from './folder';
import type { SystemTarget } from './options';
import { answerQuestions } from './questions';
import { pathSetting, spawnTool, type SystemClient } from './tools';

/** The one connection of the user's own `ssh`, which every command of Koda shares (L24b §5.2). */

export interface MasterRequest {
  host: Pick<HostRecord, 'auth' | 'keyPath'>;
  target: SystemTarget;
  /** Kinds of key that are known of this host. */
  knownKinds: readonly string[];
  /** Undefined lets the login begin. Nothing goes to the server before the answer. */
  check(key: ShownKey): LinkFailure | undefined;
  secret(kind: 'passphrase' | 'password'): string | undefined;
  ask?: AskPerson | undefined;
  signal: AbortSignal;
  onStage?(stage: 'login'): void;
  /** For the transfers of Git alone, on a connection of their own (R4864). */
  forwardAgent?: boolean;
}

export interface Master {
  folder: Folder;
  key: ShownKey;
  server: string;
  closed: Promise<void>;
  isOpen(): boolean;
  end(): void;
  /** Whether the server said lately that it forwards nothing. */
  prohibited(): boolean;
}

const kindsOf = (known: readonly string[]) =>
  known.flatMap((kind) => (kind === 'ssh-rsa' ? ['rsa-sha2-512', 'rsa-sha2-256'] : [kind]));

function argsOf({ target, knownKinds, forwardAgent }: MasterRequest, folder: Folder, log: string) {
  const kinds = kindsOf(knownKinds).filter((kind) => /^[a-z0-9@.-]+$/.test(kind));
  const options = [
    // The question about the key goes to Koda, so no file of the user is read or written for it.
    ...['StrictHostKeyChecking=yes', 'UserKnownHostsFile=/dev/null'],
    ...['GlobalKnownHostsFile=/dev/null', 'UpdateHostKeys=no', 'CheckHostIP=no'],
    ...['VerifyHostKeyDNS=no', 'ControlPersist=no', 'ForkAfterAuthentication=no', 'Tunnel=no'],
    // The program that is asked decides who is there to answer.
    ...['BatchMode=no', 'NumberOfPasswordPrompts=1', 'ConnectTimeout=20'],
    `ServerAliveInterval=${target.aliveSeconds || TIMES.keepaliveMs / 1_000}`,
    `ServerAliveCountMax=${TIMES.keepaliveCount}`,
    ...(kinds.length > 0 ? [`HostKeyAlgorithms=^${kinds.join(',')}`] : []),
  ].flatMap((option) => ['-o', option]);
  return [
    ...['-M', '-N', '-v', '-E', log],
    ...(forwardAgent ? ['-o', 'ForwardAgent=yes'] : []),
    ...pathSetting('ControlPath', folder.control),
    ...['-o', `KnownHostsCommand="${folder.asks.replaceAll('%', '%%')}" koda-key %I %t %K`],
    ...options,
    ...target.args,
    ...['--', target.destination],
  ];
}

/** What the last words of `ssh` mean. */
function meaning(said: readonly string[], locked: boolean): LinkFailure {
  const text = said.join('\n');
  if (/permission denied|too many authentication failures|no more authentication/i.test(text))
    return locked
      ? new LinkFailure('needs-user', 'host.secret_missing', { reason: 'secret' })
      : new LinkFailure('auth-rejected', 'host.auth_failed');
  return unreachable('ssh ended');
}

export async function openMaster(
  request: MasterRequest,
  { clock, client, tmp }: { clock: Clock; client: SystemClient; tmp: string },
): Promise<Master> {
  const { signal, target } = request;
  if (signal.aborted) throw unreachable('stopped');
  let key: ShownKey | undefined;
  let server = '';
  let refused: LinkFailure | undefined;
  let child: SpawnedProcess | undefined;
  let open = true;
  let prohibitedAt = -Infinity;
  let ready: () => void = () => undefined;
  let failed: (failure: LinkFailure) => void = () => undefined;
  const connected = new Promise<void>((resolve, reject) => ([ready, failed] = [resolve, reject]));
  connected.catch(() => undefined);
  const said: string[] = [];
  const kill = () => child?.kill('SIGKILL');
  function fail(failure: LinkFailure): void {
    refused ??= failure;
    kill();
    failed(refused);
  }

  const questions = answerQuestions({
    host: request.host,
    target,
    secret: request.secret,
    ask: request.ask,
    fail,
    judge(shown) {
      const failure = request.check(shown);
      if (!failure) {
        key = shown;
        request.onStage?.('login');
      }
      return failure;
    },
  });
  const folder = await openFolder(client, tmp, (question) => questions.on(question));
  const stop = () => fail(unreachable('stopped'));
  const cancel = clock.setTimer(
    TIMES.handshakeMs + (request.ask ? TIMES.askedMs : TIMES.loginMs),
    () => fail(unreachable('no answer to the login')),
  );
  try {
    const log = folder.log((line) => {
      server ||= /remote software version (.+)$/.exec(line)?.[1]?.slice(0, 256) ?? '';
      if (/open failed: administratively prohibited/.test(line)) prohibitedAt = clock.now();
      if (/^debug1: Entering interactive session/.test(line)) ready();
      if (/^debug\d: /.test(line)) return;
      said.push(line.slice(0, 500));
      if (said.length > 20) said.shift();
    });
    if (!log) throw unreachable('no log');
    const env = client.env();
    child = await spawnTool(client, 'ssh', argsOf(request, folder, log.path), {
      // Before OpenSSH 8.4 it starts the program only without a terminal and with a display named.
      env: {
        SSH_ASKPASS: folder.asks,
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: env['DISPLAY'] ?? ':koda',
      },
    });
    child.stdout?.resume();
    // The words of a jump host or of a command of the user's file may name anything.
    child.stderr?.resume();
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    const closed = child.exited.then(async () => {
      open = false;
      await log.release();
      failed(refused ?? meaning(said, questions.locked()));
      await folder.close();
    });
    await connected;
    if (!key) throw unreachable('no key');
    return {
      folder,
      key,
      server,
      closed,
      isOpen: () => open,
      end() {
        child?.kill('SIGTERM');
        clock.setTimer(1_000, () => {
          if (open) kill();
        });
      },
      prohibited: () => clock.now() - prohibitedAt < 1_000,
    };
  } catch (error) {
    kill();
    if (!child) await folder.close();
    throw error;
  } finally {
    cancel();
    signal.removeEventListener('abort', stop);
  }
}
