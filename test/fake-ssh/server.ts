import { realpath, rm } from 'node:fs/promises';
import { connect, type AddressInfo } from 'node:net';
import ssh2 from 'ssh2';
import type { AuthContext, AuthenticationType, Connection, ServerChannel } from 'ssh2';
import { shortFolder } from '../fixtures/short-folder';
import { fingerprintOf, makeSshKey, type TestKey } from './keys';
import { createListeners, tie } from './listen';
import { startLink, type Link } from './link';
import { serveSession } from './session';
import type { AuthAttempt, FakeSshAccount, FakeSshLog, FakeSshOptions } from './types';

/**
 * An SSH server inside the test process (R4468). It speaks the real protocol on 127.0.0.1, runs
 * commands in a temporary home folder and writes down what it saw. The container and the Windows
 * runner cover what only OpenSSH does.
 */

export interface FakeSsh {
  host: string;
  port: number;
  home: string;
  /** The key the server shows first. */
  hostKey: TestKey;
  link: Link;
  log: FakeSshLog;
  close(): Promise<void>;
}

/** What the server offers this account. An unknown one learns nothing, as with OpenSSH. */
function methodsOf(account: FakeSshAccount | undefined): AuthenticationType[] {
  const { password, interactive } = account ?? { password: '', interactive: true };
  return [
    'publickey',
    ...(password === undefined ? [] : (['password'] as const)),
    ...(interactive ? (['keyboard-interactive'] as const) : []),
  ];
}

/** How far one connection came. */
interface Login {
  failures: number;
  factor: boolean;
  end(): void;
}

function sign(ctx: AuthContext): boolean | undefined {
  return ctx.method === 'publickey' ? ctx.signature !== undefined : undefined;
}

/** OpenSSH says "administratively prohibited". The library has no way to give a reason. */
function prohibit(client: Connection): void {
  const { _protocol: protocol } = client as unknown as {
    _protocol: { channelOpenFail(channel: number, reason: number, text: string): void };
  };
  const refuse = protocol.channelOpenFail.bind(protocol);
  protocol.channelOpenFail = (channel, _reason, text) => refuse(channel, 1, text);
}

export async function startFakeSsh(options: FakeSshOptions): Promise<FakeSsh> {
  const hostKeys = options.hostKeys ?? [makeSshKey()];
  const [hostKey] = hostKeys;
  if (!hostKey) throw new Error('A server needs a host key');
  const made = options.home === undefined;
  const home = options.home === undefined ? shortFolder('koda-ssh-') : await realpath(options.home);
  const log: FakeSshLog = { auth: [], commands: [], requests: [], forwards: [] };
  const children = new Set<{ kill(): void }>();
  const clients = new Set<Connection>();
  const allowed = options.forwarding ?? true;
  const forwards =
    typeof allowed === 'boolean'
      ? { tcp: allowed, streamLocal: allowed }
      : { tcp: true, streamLocal: true, ...allowed };

  function authenticate(ctx: AuthContext, login: Login): void {
    const account = options.users[ctx.username];
    const signed = sign(ctx);
    const attempt: AuthAttempt = { user: ctx.username, method: ctx.method, accepted: false };
    if (ctx.method === 'publickey') attempt.key = fingerprintOf(ctx.key.data);
    if (signed !== undefined) attempt.signed = signed;
    log.auth.push(attempt);
    const answer = (accepted: boolean) => {
      attempt.accepted = accepted;
      const interactive = ctx.method === 'keyboard-interactive';
      if (accepted && account?.secondFactor && !interactive && signed !== false) {
        login.factor = true;
        return ctx.reject(['keyboard-interactive'], true);
      }
      if (accepted && !(account?.secondFactor && interactive && !login.factor)) return ctx.accept();
      // OpenSSH does not count `none`.
      if (ctx.method !== 'none') login.failures += 1;
      if (login.failures >= (options.maxAuthTries ?? 6)) return login.end();
      ctx.reject(methodsOf(account));
    };
    if (!account) return answer(false);
    if (ctx.method === 'password')
      return answer(account.password !== undefined && ctx.password === account.password);
    if (ctx.method === 'publickey') {
      const offered = ctx.key.data.toString('base64');
      const line = account.keys?.find((key) => key.split(/\s+/)[1] === offered);
      if (line === undefined) return answer(false);
      if (!ctx.signature || !ctx.blob) return answer(true);
      const key = ssh2.utils.parseKey(line);
      return answer(
        !(key instanceof Error) && key.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true,
      );
    }
    if (ctx.method === 'keyboard-interactive' && account.interactive) {
      const { prompts, answers } = account.interactive;
      return ctx.prompt(
        prompts.map((prompt) => ({ prompt, echo: false })),
        (given) =>
          answer(answers.length === given.length && answers.every((one, at) => one === given[at])),
      );
    }
    answer(false);
  }

  function lead(accept: () => ServerChannel, reject: () => void, host: string, port: number): void {
    log.forwards.push({ host, port });
    const to = options.route?.(host, port) ?? { host, port };
    const near = ['127.0.0.1', 'localhost', '::1'].includes(to.host);
    if (!forwards.tcp || !near) return reject();
    const socket = connect({ host: '127.0.0.1', port: to.port });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      tie(accept(), socket);
    });
  }

  function serve(client: Connection): void {
    clients.add(client);
    if (!forwards.tcp && !forwards.streamLocal) prohibit(client);
    const back = createListeners(client);
    let user = '';
    let sessions = 0;
    const login: Login = { failures: 0, factor: false, end: () => void client.end() };
    client
      .on('authentication', (ctx) => {
        user = ctx.username;
        authenticate(ctx, login);
      })
      .on('session', (accept, reject) => {
        if (sessions >= (options.maxSessions ?? 10)) return reject();
        sessions += 1;
        const session = accept();
        session.on('close', () => (sessions -= 1));
        serveSession(session, { options, log, user, home, children });
      })
      .on('tcpip', (accept, reject, { destIP, destPort }) => lead(accept, reject, destIP, destPort))
      .on('openssh.streamlocal', (accept, reject, { socketPath }) => {
        log.requests.push(`streamlocal:${socketPath}`);
        if (!forwards.streamLocal) return reject();
        const socket = connect({ path: socketPath });
        socket.once('error', reject);
        socket.once('connect', () => {
          tie(accept(), socket);
        });
      })
      .on('request', (accept, reject, name, info) => {
        log.requests.push(name);
        const refuse = () => void reject?.();
        if (!forwards[name.includes('streamlocal') ? 'streamLocal' : 'tcp']) return refuse();
        const { bindAddr, bindPort, socketPath } = info as unknown as {
          bindAddr: string;
          bindPort: number;
          socketPath: string;
        };
        const closed = (at: string) =>
          void back.cancel(at).then((found) => (found ? accept?.() : refuse()));
        switch (name as string) {
          case 'tcpip-forward':
            return back.tcp(bindAddr, bindPort, (port) => void accept?.(port), refuse);
          case 'cancel-tcpip-forward':
            return closed(`tcp:${bindPort}`);
          case 'streamlocal-forward@openssh.com':
            return back.socket(socketPath, () => void accept?.(), refuse);
          case 'cancel-streamlocal-forward@openssh.com':
            return closed(`socket:${socketPath}`);
          default:
            return refuse();
        }
      })
      .on('error', () => undefined)
      .on('close', () => clients.delete(client));
  }

  const server = new ssh2.Server(
    {
      hostKeys: hostKeys.map(({ privateKey }) => privateKey),
      ident: options.ident ?? 'OpenSSH_9.6',
      ...(options.banner === undefined ? {} : { banner: options.banner }),
    },
    (client) => {
      // The types of the library leave this out.
      (client as Connection & { setNoDelay(on: boolean): void }).setNoDelay(true);
      serve(client);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const link = await startLink({
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
  });

  return {
    host: link.host,
    port: link.port,
    home,
    hostKey,
    link,
    log,
    async close() {
      for (const child of children) child.kill();
      for (const client of clients) client.end();
      await link.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (made) await rm(home, { recursive: true, force: true });
    },
  };
}
