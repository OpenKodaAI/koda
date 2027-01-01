import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';
import ssh2 from 'ssh2';
import type { ServerHostKeyAlgorithm } from 'ssh2';
import type { Clock } from '../../kernel';
import type { UserAgent } from './agents';
import { asFailure, unreachable, type LinkFailure } from './failure';
import { createLogin, type AskPerson, type Credentials } from './login';

/** One SSH connection: the key check, then the login (L24b §5.1, §5.3). */

export const TIMES = {
  handshakeMs: 20_000,
  /** An agent may ask its user to touch a key, also while Koda works in the background. */
  loginMs: 60_000,
  askedMs: 9 * 60_000,
  keepaliveMs: 15_000,
  keepaliveCount: 3,
} as const;

/** The key that a server showed. */
export interface ShownKey {
  alg: string;
  sha256: string;
  blob: Buffer;
}

export function shownKey(blob: Buffer): ShownKey {
  const length = blob.length >= 4 ? blob.readUInt32BE(0) : 0;
  const alg = blob.subarray(4, 4 + Math.min(length, 64)).toString('latin1');
  const hash = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  return { alg, sha256: `SHA256:${hash}`, blob };
}

/** SHA-1 signatures stay out: the defaults of the library without `ssh-rsa` (L24b §5.1). */
const HOST_KEYS: readonly ServerHostKeyAlgorithm[] = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-512',
  'rsa-sha2-256',
];

/**
 * The kinds of key that Koda already knows of this host come first, as in OpenSSH. A server that
 * got a second key would else look like one with a changed key.
 */
export function keyOrder(known: readonly string[]): ServerHostKeyAlgorithm[] {
  const isKnown = (name: ServerHostKeyAlgorithm) =>
    known.includes(name.startsWith('rsa-') ? 'ssh-rsa' : name);
  return [...HOST_KEYS.filter(isKnown), ...HOST_KEYS.filter((name) => !isKnown(name))];
}

export interface ConnectRequest {
  /** Opened by the caller: a socket, a channel of a jump host or the pipes of a command. */
  transport: Duplex;
  username: string;
  /** For the login and for the calls that forward it. Nothing is asked of it before the login. */
  agent?: UserAgent | undefined;
  /** Kinds of key that are known of this host. */
  knownKinds: readonly string[];
  /** Undefined lets the login begin. Nothing goes to the server before the answer. */
  check(key: ShownKey): LinkFailure | undefined;
  /** Read after the key was accepted, so that no secret is in memory for an unknown server. */
  credentials(): Promise<Credentials>;
  ask?: AskPerson | undefined;
  keepaliveMs?: number | undefined;
  signal: AbortSignal;
  onStage?(stage: 'login'): void;
}

export interface SshConnection {
  readonly client: ssh2.Client;
  readonly key: ShownKey;
  /** The software of the server, from its first line. */
  readonly server: string;
  readonly closed: Promise<void>;
  isOpen(): boolean;
  end(): void;
}

/** The library keeps it to itself. `library.test.ts` fails when that changes. */
const serverOf = (client: ssh2.Client): string => {
  const said = (client as unknown as { _remoteVer?: unknown })._remoteVer;
  return typeof said === 'string' ? said.replace(/[^\x20-\x7e]/g, '').slice(0, 256) : '';
};

export function openConnection(request: ConnectRequest, clock: Clock): Promise<SshConnection> {
  const { transport, username, signal } = request;
  const client = new ssh2.Client();
  let shown: ShownKey | undefined;
  let refused: LinkFailure | undefined;
  let login: ReturnType<typeof createLogin> | undefined;
  let open = true;
  let settled = false;
  let closed: () => void = () => undefined;
  const whenClosed = new Promise<void>((resolve) => (closed = resolve));

  return new Promise<SshConnection>((resolve, reject) => {
    let cancel = clock.setTimer(TIMES.handshakeMs, () => fail(unreachable('no handshake')));
    const stop = () => fail(unreachable('stopped'));

    function settle(): boolean {
      if (settled) return false;
      settled = true;
      cancel();
      signal.removeEventListener('abort', stop);
      return true;
    }
    function fail(failure: LinkFailure): void {
      if (!settle()) return;
      client.destroy();
      transport.destroy();
      reject(failure);
    }
    /** What an error or an end means depends on how far the attempt came. */
    const ended = (text: string) => {
      if (refused) return refused;
      return login?.rejected() ? login.failure() : unreachable(text);
    };

    signal.addEventListener('abort', stop, { once: true });
    client.on('error', (error: Error & { level?: string }) => {
      // An agent that does not answer or refuses one key: the next method has its turn.
      if (error.level === 'agent') return;
      fail(
        error.level === 'client-authentication' && login ? login.failure() : ended(error.message),
      );
    });
    client.on('close', () => {
      open = false;
      fail(ended('closed'));
      closed();
    });
    // The server wants another password first. That is a matter for a person.
    client.on('change password', () => login && fail(login.failure()));
    client.on('ready', () => {
      if (!shown || !settle()) return;
      resolve({
        client,
        key: shown,
        server: serverOf(client),
        closed: whenClosed,
        isOpen: () => open,
        end() {
          client.end();
          // A server that does not answer would keep the socket for minutes.
          clock.setTimer(1_000, () => transport.destroy());
        },
      });
    });

    if (signal.aborted) return stop();
    client.connect({
      sock: transport,
      username,
      ...(request.agent ? { agent: request.agent } : {}),
      // Every phase has its own time above, so the one of the library is off.
      readyTimeout: 0,
      keepaliveInterval: request.keepaliveMs ?? TIMES.keepaliveMs,
      keepaliveCountMax: TIMES.keepaliveCount,
      algorithms: { serverHostKey: keyOrder(request.knownKinds) },
      hostVerifier(blob: Buffer, accept: (valid: boolean) => void) {
        const key = shownKey(blob);
        // Asked again at every key exchange, also hours later.
        if (shown) return accept(shown.blob.equals(blob));
        refused = request.check(key);
        if (refused) {
          const failure = refused;
          accept(false);
          return fail(failure);
        }
        shown = key;
        request.onStage?.('login');
        cancel();
        const wait = request.ask ? TIMES.askedMs : TIMES.loginMs;
        cancel = clock.setTimer(wait, () => fail(ended('no answer to the login')));
        request.credentials().then(
          (credentials) => {
            login = createLogin(credentials, request.ask, () => login && fail(login.failure()));
            accept(true);
          },
          (error: unknown) => fail(asFailure(error)),
        );
      },
      authHandler: (left, partial, next) => {
        if (login) login.handler(left, partial, next);
        else fail(unreachable('login before the key'));
      },
    });
    // Small messages go back and forth. Waiting to fill a packet costs 40 ms for each of them.
    client.setNoDelay(true);
  });
}
