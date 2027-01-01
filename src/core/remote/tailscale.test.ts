import { expect, it } from 'vitest';
import { createTailnet } from './tailscale';

const NAME = 'desk.tail1234.ts.net';
const HOST = `${NAME}:443`;
type Handlers = Record<string, { Proxy?: string; Path?: string }>;

/** What `tailscale` says and does, as its documentation and its JSON describe it. */
function tailscale(
  change: { status?: object; handlers?: Handlers; funnel?: boolean; tcp?: object } = {},
) {
  const calls: string[] = [];
  const handlers: Handlers = { ...change.handlers };
  const answer = (value: unknown) => ({
    exitCode: 0,
    stdout: typeof value === 'string' ? value : JSON.stringify(value),
    stderr: '',
    notFound: false,
  });
  const runner = {
    installed: true,
    works: true,
    run(command: string, args: readonly string[]) {
      if (!runner.installed)
        return Promise.resolve({ exitCode: null, stdout: '', stderr: '', notFound: true });
      const line = args.join(' ');
      calls.push(`${command} ${line}`);
      if (line === 'status --json')
        return Promise.resolve(
          answer({
            BackendState: 'Running',
            Self: { DNSName: `${NAME}.` },
            CertDomains: [NAME],
            ...change.status,
          }),
        );
      if (line === 'serve status --json')
        return Promise.resolve(
          answer(
            Object.keys(handlers).length === 0 && !change.tcp
              ? {}
              : {
                  TCP: { '443': { HTTPS: true }, ...change.tcp },
                  Web: { [HOST]: { Handlers: handlers } },
                  AllowFunnel: { [HOST]: change.funnel ?? false },
                },
          ),
        );
      if (!runner.works)
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'no', notFound: false });
      if (args.at(-1) === 'off') Reflect.deleteProperty(handlers, '/');
      else handlers['/'] = { Proxy: String(args.at(-1)) };
      return Promise.resolve(answer(''));
    },
  };
  return { runner, calls, handlers };
}
const reasonOf = (work: Promise<unknown>) =>
  work.then(
    () => 'none',
    (error: unknown) =>
      (error as { code: string; messageRef: { params?: { reason?: string } } }).messageRef.params
        ?.reason,
  );

it('maps the tailnet name to this computer and takes only that away', async () => {
  const fake = tailscale({ handlers: { '/notes': { Proxy: 'http://127.0.0.1:3000' } } });
  const tailnet = createTailnet({ runner: fake.runner, platform: 'linux' });
  expect(await tailnet.up(7319)).toBe(`https://${NAME}`);
  expect(fake.handlers).toEqual({
    '/': { Proxy: 'http://127.0.0.1:7319' },
    '/notes': { Proxy: 'http://127.0.0.1:3000' },
  });
  await tailnet.down();
  expect(fake.handlers).toEqual({ '/notes': { Proxy: 'http://127.0.0.1:3000' } });
  await tailnet.down();
  expect(fake.calls.filter((call) => call.endsWith('off'))).toHaveLength(1);
});

it('says why it cannot, and changes nothing then', async () => {
  const cases = [
    [{ status: { BackendState: 'NeedsLogin' } }, 'signed_out'],
    [{ status: { CertDomains: null } }, 'https_disabled'],
    [{ status: { Self: { DNSName: 'evil.example/..' } } }, 'https_disabled'],
    [{ status: { BackendState: 7 } }, 'failed'],
    [{ handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } }, 'in_use'],
    [{ handlers: { '/': { Path: '/srv' } } }, 'in_use'],
    [{ tcp: { '443': { TCPForward: '127.0.0.1:22' } } }, 'in_use'],
    [{ handlers: { '/notes': {} }, funnel: true }, 'funnel'],
  ] as const;
  for (const [change, reason] of cases) {
    const fake = tailscale(change);
    const tailnet = createTailnet({ runner: fake.runner, platform: 'linux' });
    expect(await reasonOf(tailnet.up(7319)), reason).toBe(reason);
    await tailnet.down();
    expect(fake.calls.filter((call) => !call.endsWith('--json'))).toEqual([]);
  }
  const none = tailscale();
  none.runner.installed = false;
  const tailnet = createTailnet({ runner: none.runner, platform: 'darwin' });
  expect(await reasonOf(tailnet.up(7319))).toBe('missing');
});

it('R5313: notices a Funnel that came later, and takes a silent Tailscale for none', async () => {
  const change = { funnel: false };
  const fake = tailscale(change);
  const tailnet = createTailnet({ runner: fake.runner, platform: 'linux' });
  expect(await reasonOf(tailnet.check())).toBe('none');
  await tailnet.up(7319);
  expect(await reasonOf(tailnet.check())).toBe('none');
  change.funnel = true;
  expect(await reasonOf(tailnet.check())).toBe('funnel');
  fake.runner.installed = false;
  expect(await reasonOf(tailnet.check())).toBe('none');
});

it('goes on with the mapping of a Core that ended without a goodbye', async () => {
  const fake = tailscale({ handlers: { '/': { Proxy: 'http://127.0.0.1:7319' } } });
  const tailnet = createTailnet({ runner: fake.runner, platform: 'linux' });
  expect(await tailnet.up(7319)).toBe(`https://${NAME}`);
});

it('leaves what the user put there since', async () => {
  const fake = tailscale();
  const tailnet = createTailnet({ runner: fake.runner, platform: 'linux' });
  await tailnet.up(7319);
  fake.handlers['/'] = { Proxy: 'http://127.0.0.1:3000' };
  await tailnet.down();
  expect(fake.handlers['/']).toEqual({ Proxy: 'http://127.0.0.1:3000' });
});

it('says that the program refused', async () => {
  const fake = tailscale();
  fake.runner.works = false;
  const tailnet = createTailnet({ runner: fake.runner, platform: 'linux' });
  expect(await reasonOf(tailnet.up(7319))).toBe('failed');
});
