import { connect } from 'node:net';
import ssh2 from 'ssh2';
import type { ParsedKey } from 'ssh2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fingerprintOf,
  makeSshKey,
  startFakeAgent,
  startFakeSsh,
  type FakeSshOptions,
  type TestKey,
} from '../../../../test/fake-ssh';
import { FakeClock, realClock, type Clock } from '../../kernel';
import { UserAgent } from './agents';
import { keyOrder, openConnection, type ConnectRequest, type SshConnection } from './connection';
import { LinkFailure } from './failure';
import type { Credentials, LoginQuestion } from './login';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});
async function serve(options: FakeSshOptions) {
  const server = await startFakeSsh(options);
  closers.push(() => server.close());
  return server;
}
const parse = ({ privateKey }: TestKey): ParsedKey => {
  const key = ssh2.utils.parseKey(privateKey);
  if (key instanceof Error) throw key;
  return key;
};
type Outcome = { connection: SshConnection } | { failure: LinkFailure };
async function dial(
  server: { host: string; port: number },
  credentials: Partial<Credentials>,
  more: Partial<ConnectRequest> = {},
  clock: Clock = realClock,
): Promise<Outcome> {
  try {
    const connection = await openConnection(
      {
        transport: connect(server.port, server.host),
        username: 'me',
        knownKinds: [],
        check: () => undefined,
        credentials: () => Promise.resolve({ username: 'me', keys: [], ...credentials }),
        signal: new AbortController().signal,
        ...more,
      },
      clock,
    );
    closers.push(() => connection.end());
    return { connection };
  } catch (error) {
    if (error instanceof LinkFailure) return { failure: error };
    throw error;
  }
}
const what = (outcome: Outcome) =>
  'failure' in outcome
    ? [outcome.failure.event, outcome.failure.code, outcome.failure.reason]
    : 'open';

describe('one SSH connection', () => {
  it('shows the key first and asks for no secret when it is refused', async () => {
    const server = await serve({ users: { me: { password: 'pw' } } });
    const credentials = vi.fn();
    const outcome = await dial(
      server,
      {},
      { credentials, check: () => new LinkFailure('key-unknown', 'host.untrusted_key') },
    );
    expect(what(outcome)).toEqual(['key-unknown', 'host.untrusted_key', undefined]);
    expect(credentials).not.toHaveBeenCalled();
    expect(server.log.auth).toEqual([]);
    const known = await dial(server, { password: 'pw' });
    expect('connection' in known && known.connection).toMatchObject({
      key: { alg: 'ssh-ed25519', sha256: fingerprintOf(server.hostKey.publicKey) },
      server: 'OpenSSH_9.6',
    });
  });

  it('asks for the kind of key it knows, and never for SHA-1', async () => {
    const [ed, rsa] = [makeSshKey(), makeSshKey('rsa')];
    const server = await serve({ users: { me: { password: 'pw' } }, hostKeys: [ed, rsa] });
    const shown = async (knownKinds: string[]) => {
      const outcome = await dial(server, { password: 'pw' }, { knownKinds });
      return 'connection' in outcome ? outcome.connection.key.sha256 : what(outcome);
    };
    expect(await shown([])).toBe(fingerprintOf(ed.publicKey));
    expect(await shown(['ssh-rsa'])).toBe(fingerprintOf(rsa.publicKey));
    expect(keyOrder(['ssh-rsa'])).not.toContain('ssh-rsa');
  });

  it('tries the agent, then the keys, then the password, each once', async () => {
    const [stranger, mine] = [makeSshKey(), makeSshKey()];
    const agent = await startFakeAgent([stranger]);
    closers.push(() => agent.close());
    const server = await serve({ users: { me: { password: 'pw' } } });
    const outcome = await dial(server, {
      agent: new UserAgent(['/nobody.sock', agent.path]),
      keys: [parse(mine)],
      password: 'pw',
    });
    expect(what(outcome)).toBe('open');
    expect(server.log.auth.map(({ method, key }) => key ?? method)).toEqual([
      'none',
      fingerprintOf(stranger.publicKey),
      fingerprintOf(mine.publicKey),
      'password',
    ]);
  });

  it('offers only the keys that `IdentitiesOnly` leaves, so that few attempts count', async () => {
    const others = Array.from({ length: 6 }, () => makeSshKey());
    const mine = makeSshKey();
    const agent = await startFakeAgent([...others, mine]);
    closers.push(() => agent.close());
    const server = await serve({ users: { me: { keys: [mine.publicKey] } } });
    expect(what(await dial(server, { agent: new UserAgent([agent.path]) }))).toEqual([
      'auth-rejected',
      'host.auth_failed',
      undefined,
    ]);
    const only = new UserAgent([agent.path], [parse(mine).getPublicSSH()]);
    expect(what(await dial(server, { agent: only }))).toBe('open');
  });

  it('takes the end of the connection after a turned-down password for a rejection', async () => {
    const server = await serve({ users: { me: { password: 'pw' } }, maxAuthTries: 1 });
    const wrong = await dial(server, { password: 'nope' });
    expect(what(wrong)).toEqual(['auth-rejected', 'host.auth_failed', undefined]);
    // Without a credential nothing was turned down, but only a person can add one.
    const free = await serve({ users: { me: { password: 'pw' } } });
    expect(what(await dial(free, {}))).toEqual(['auth-rejected', 'host.auth_failed', undefined]);
  });

  it('answers a question about the password by itself and leaves every other to a person', async () => {
    const asks = (prompt: string, answer: string) =>
      serve({ users: { me: { interactive: { prompts: [prompt], answers: [answer] } } } });
    const plain = await asks('Password: ', 'pw');
    expect(what(await dial(plain, { password: 'pw' }))).toBe('open');

    const code = await asks('Verification code: ', '123456');
    expect(what(await dial(code, { password: 'pw' }))).toEqual([
      'needs-user',
      'host.auth_interactive_required',
      'prompt',
    ]);
    const heard: LoginQuestion[] = [];
    const ask = (question: LoginQuestion) => {
      heard.push(question);
      return Promise.resolve(['123456']);
    };
    expect(what(await dial(code, { password: 'pw' }, { ask }))).toBe('open');
    expect(heard).toEqual([
      { instructions: '', prompts: [{ text: 'Verification code: ', echo: false }] },
    ]);
    const closedForm = () => Promise.resolve(undefined);
    expect(what(await dial(code, { password: 'pw' }, { ask: closedForm }))[0]).toBe('needs-user');
  });

  it('asks for the second factor after a key', async () => {
    const mine = makeSshKey();
    const server = await serve({
      users: {
        me: {
          keys: [mine.publicKey],
          secondFactor: true,
          interactive: { prompts: ['Password: '], answers: ['of the day'] },
        },
      },
    });
    const keys = [parse(mine)];
    // After a first factor even "Password" is another one than Koda's.
    expect(what(await dial(server, { keys, password: 'stored' }))[0]).toBe('needs-user');
    const ask = () => Promise.resolve(['of the day']);
    expect(what(await dial(server, { keys }, { ask }))).toBe('open');
  });

  it('gives up a silent server, a stopped attempt and a cut one', async () => {
    const server = await serve({ users: { me: { password: 'pw' } } });
    server.link.freeze();
    const clock = new FakeClock();
    const waiting = dial(server, { password: 'pw' }, {}, clock);
    await vi.waitFor(() => expect(server.link.total()).toBe(1));
    clock.advance(20_000);
    expect(what(await waiting)).toEqual(['lost', 'host.unreachable', undefined]);
    server.link.restore();
    const stop = new AbortController();
    const stopped = dial(server, { password: 'pw' }, { signal: stop.signal });
    stop.abort();
    expect(what(await stopped)[0]).toBe('lost');
    const check = () => {
      server.link.cut({ refuse: true });
      return undefined;
    };
    expect(what(await dial(server, {}, { check }))[0]).toBe('lost');
  });

  it('sends small messages at once: a wait for more costs 40 ms for each', async () => {
    const server = await serve({ users: { me: { password: 'right' } } });
    const transport = connect(server.port, server.host);
    const now = vi.spyOn(transport, 'setNoDelay');
    await dial(server, { password: 'right' }, { transport });
    expect(now).toHaveBeenCalledWith(true);
  });

  it('says when the connection is over', async () => {
    const server = await serve({ users: { me: { password: 'pw' } } });
    const outcome = await dial(server, { password: 'pw' });
    if (!('connection' in outcome)) throw outcome.failure;
    expect(outcome.connection.isOpen()).toBe(true);
    server.link.cut();
    await outcome.connection.closed;
    expect(outcome.connection.isOpen()).toBe(false);
  });
});
