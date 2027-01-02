import { expect, it, vi } from 'vitest';
import { createTailnet } from './tailscale';
import { memoryOf, reasonOf } from '../../../test/fixtures/tailscale';

const NAME = 'desk.tail1234.ts.net';
const HOST = `${NAME}:443`;
const at = (port: number) => `http://127.0.0.1:${port.toString()}`;
type Handlers = Record<string, { Proxy?: string; Path?: string }>;
interface Config {
  TCP?: Record<string, object>;
  Web?: Record<string, { Handlers: Handlers }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, { TCP: Record<string, object> }>;
}
/** One mapping of somebody at a port. */
const web = (port: number, handlers: Handlers, name = NAME): Config => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`${name}:${port.toString()}`]: { Handlers: handlers } },
});

/** What `tailscale` says and does, as its sources describe it (the one of `test/fixtures` can be started). */
function tailscale(change: { status?: object; serve?: Config } = {}) {
  const calls: string[] = [];
  const config: Config = structuredClone(change.serve ?? {});
  const answer = (value: unknown) => ({
    exitCode: 0,
    stdout: typeof value === 'string' ? value : JSON.stringify(value),
    stderr: '',
    notFound: false,
  });
  const runner = {
    /** Each program that is there, and the code that it ends with. */
    programs: { tailscale: 0 } as Record<string, number>,
    works: true,
    name: NAME,
    run(command: string, args: readonly string[]) {
      const code = runner.programs[command];
      if (code === undefined)
        return Promise.resolve({ exitCode: null, stdout: '', stderr: '', notFound: true });
      const line = args.join(' ');
      calls.push(`${command} ${line}`);
      if (code !== 0)
        return Promise.resolve({ exitCode: code, stdout: '', stderr: 'gone', notFound: false });
      if (line === 'status --json --peers=false')
        return Promise.resolve(
          answer({
            Version: '1.106.6-1-t30c547a20',
            BackendState: 'Running',
            Self: { DNSName: `${runner.name}.` },
            CertDomains: [runner.name],
            ...change.status,
          }),
        );
      if (line === 'serve status --json') return Promise.resolve(answer(config));
      if (args[0] === 'cert') return Promise.resolve(answer('-----BEGIN CERTIFICATE-----'));
      const port = /--https=(\d+)/.exec(line)?.[1] ?? '';
      const host = `${runner.name}:${port}`;
      const handlers = config.Web?.[host]?.Handlers ?? {};
      if (!runner.works || (args.at(-1) === 'off' && !handlers['/']))
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'no', notFound: false });
      if (args.at(-1) === 'off') Reflect.deleteProperty(handlers, '/');
      else handlers['/'] = { Proxy: String(args.at(-1)) };
      config.Web = { ...config.Web, [host]: { Handlers: handlers } };
      config.TCP = { ...config.TCP, [port]: { HTTPS: true } };
      if (Object.keys(handlers).length === 0) {
        Reflect.deleteProperty(config.Web, host);
        Reflect.deleteProperty(config.TCP, port);
      }
      return Promise.resolve(answer(''));
    },
  };
  /** Another start of Koda keeps the Tailscale and the memory. */
  const memory = memoryOf();
  const start = (platform: NodeJS.Platform = 'linux') =>
    createTailnet({ runner, platform, memory, logger: { warn: vi.fn() } });
  const proxyAt = (host: string) => config.Web?.[host]?.Handlers['/']?.Proxy;
  return { runner, calls, config, memory, start, proxyAt };
}
const changes = (calls: readonly string[]) =>
  calls
    .filter((call) => call.includes(' serve --') || call.includes(' serve status') === false)
    .filter((call) => call.includes(' serve '));

it('maps the tailnet name to this computer and takes only that away', async () => {
  const fake = tailscale({ serve: web(8_443, { '/': { Proxy: at(3000) } }) });
  const tailnet = fake.start();
  expect(await tailnet.up(7319)).toBe(`https://${NAME}`);
  expect(fake.proxyAt(HOST)).toBe(at(7319));
  await tailnet.down();
  expect(fake.config).toEqual(web(8_443, { '/': { Proxy: at(3000) } }));
  await tailnet.down();
  expect(fake.calls.filter((call) => call.endsWith('off'))).toHaveLength(1);
});

it('says why it cannot, and changes nothing then', async () => {
  const everywhere = (handlers: Handlers): Config =>
    [443, 8_443, 9_443, 10_443, 11_443].reduce<Config>((all, port) => {
      const one = web(port, handlers);
      return { TCP: { ...all.TCP, ...one.TCP }, Web: { ...all.Web, ...one.Web } };
    }, {});
  const cases = [
    [{ status: { BackendState: 'NeedsLogin' } }, 'signed_out'],
    [{ status: { BackendState: 'NoState' } }, 'starting'],
    [{ status: { BackendState: 'Other' } }, 'failed'],
    [{ status: { BackendState: 7 } }, 'failed'],
    [{ status: { Self: { DNSName: 'evil.example/..' } } }, 'https_disabled'],
    [{ status: { Self: null } }, 'https_disabled'],
    [{ serve: everywhere({ '/': { Proxy: at(3000) } }) }, 'in_use'],
  ] as const;
  for (const [change, reason] of cases) {
    const fake = tailscale(change);
    const tailnet = fake.start();
    expect(await reasonOf(tailnet.up(7319)), reason).toBe(reason);
    await tailnet.down();
    expect(changes(fake.calls)).toEqual([]);
  }
  const none = tailscale();
  none.runner.programs = {};
  expect(await reasonOf(none.start('darwin').up(7319))).toBe('missing');
});

it('R5900: goes on to the next place when a program is there and does not work', async () => {
  const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  const fake = tailscale();
  // The launcher of an app that was removed, and the one of Homebrew without its daemon.
  fake.runner.programs = {
    '/usr/local/bin/tailscale': 127,
    '/opt/homebrew/bin/tailscale': 1,
    [app]: 0,
  };
  expect(await fake.start('darwin').up(7319)).toBe(`https://${NAME}`);
  expect(changes(fake.calls)[0]).toContain(app);
  fake.runner.programs[app] = 1;
  expect(await reasonOf(fake.start('darwin').up(7319))).toBe('not_running');
  fake.runner.programs = { '/usr/local/bin/tailscale': 127 };
  expect(await reasonOf(fake.start('darwin').up(7319))).toBe('missing');
});

it('takes a name with capitals, and one that is not of ts.net', async () => {
  for (const [said, origin] of [
    ['Desk.Yak-Bebop.ts.net', 'https://desk.yak-bebop.ts.net'],
    ['desk.example.org', 'https://desk.example.org'],
  ] as const) {
    const fake = tailscale({
      status: { Self: { DNSName: `${said}.` }, CertDomains: [said] },
    });
    fake.runner.name = said.toLowerCase();
    expect(await fake.start().up(7319)).toBe(origin);
  }
});

it.each([
  ['a page', web(443, { '/': { Proxy: at(3000) } })],
  ['a folder', web(443, { '/': { Path: '/srv' } })],
  // The same address is the same origin: that page could read the keys of the phone.
  ['another path', web(443, { '/notes': { Proxy: at(3000) } })],
  ['a TCP port', { TCP: { '443': { TCPForward: '127.0.0.1:22' } } }],
  ['a command in a terminal', { Foreground: { abc: { TCP: { '443': { HTTPS: true } } } } }],
  ['a Funnel', { ...web(443, { '/notes': {} }), AllowFunnel: { [HOST]: true } }],
] as [string, Config][])(
  'R5902: takes another port when the user serves %s at the first one',
  async (_what, serve) => {
    const fake = tailscale({ serve });
    const tailnet = fake.start();
    expect(await tailnet.up(7319)).toBe(`https://${NAME}:8443`);
    expect(fake.proxyAt(`${NAME}:8443`)).toBe(at(7319));
    await tailnet.down();
    expect(fake.config).toMatchObject(serve);
    expect(fake.proxyAt(`${NAME}:8443`)).toBeUndefined();
  },
);

it('R5902: keeps the port, because the phones know it as a part of the address', async () => {
  const fake = tailscale({ serve: web(443, { '/': { Proxy: at(3000) } }) });
  const first = fake.start();
  await first.up(7319);
  await first.down();
  // The user stopped what was at 443.
  Reflect.deleteProperty(fake.config, 'Web');
  Reflect.deleteProperty(fake.config, 'TCP');
  expect(await fake.start().up(7319)).toBe(`https://${NAME}:8443`);
});

it('R5903: replaces its own mapping of a Core that ended without a goodbye', async () => {
  const fake = tailscale();
  await fake.start().up(7319);
  // The port of Koda changed since.
  expect(await fake.start().up(7400)).toBe(`https://${NAME}`);
  expect(fake.proxyAt(HOST)).toBe(at(7400));
  // And the way in was changed since: the next start takes the old one away.
  await fake.start().down();
  expect(fake.proxyAt(HOST)).toBeUndefined();
});

it('goes on with a mapping to its own port that nobody wrote down', async () => {
  const fake = tailscale({ serve: web(443, { '/': { Proxy: at(7319) } }) });
  expect(await fake.start().up(7319)).toBe(`https://${NAME}`);
});

it('leaves what the user put there since', async () => {
  const fake = tailscale();
  const tailnet = fake.start();
  await tailnet.up(7319);
  Object.assign(fake.config, web(443, { '/': { Proxy: at(3000) } }));
  await tailnet.down();
  expect(fake.proxyAt(HOST)).toBe(at(3000));
  // It is not taken for a mapping of Koda at the next start either.
  expect(await fake.start().up(7319)).toBe(`https://${NAME}:8443`);
  expect(fake.proxyAt(HOST)).toBe(at(3000));
});

it('R5313: notices a Funnel that came later, and takes a silent Tailscale for none', async () => {
  const fake = tailscale();
  const tailnet = fake.start();
  expect(await tailnet.check()).toBe(true);
  await tailnet.up(7319);
  expect(await tailnet.check()).toBe(true);
  fake.config.AllowFunnel = { [HOST]: true };
  expect(await reasonOf(tailnet.check())).toBe('funnel');
  // A start says it too, and does not look for a port where nobody would notice.
  expect(await reasonOf(fake.start().up(7319))).toBe('funnel');
  fake.runner.programs = {};
  expect(await tailnet.check()).toBe(true);
});

it('R5904: notices that its address is gone', async () => {
  const fake = tailscale();
  const tailnet = fake.start();
  await tailnet.up(7319);
  fake.runner.name = 'laptop.tail1234.ts.net';
  expect(await tailnet.check()).toBe(false);
  expect(await tailnet.up(7319)).toBe('https://laptop.tail1234.ts.net');
  // What is left at the old name is no reason for another port, also when the one of Koda changed.
  expect(await tailnet.up(7400)).toBe('https://laptop.tail1234.ts.net');
  Reflect.deleteProperty(fake.config, 'Web');
  expect(await tailnet.check()).toBe(false);
});

it('says that the program refused, and believes no success without a mapping', async () => {
  const fake = tailscale();
  fake.runner.works = false;
  expect(await reasonOf(fake.start().up(7319))).toBe('failed');
  const silent = tailscale();
  const { run } = silent.runner;
  silent.runner.run = (command, args) =>
    args.includes('--bg')
      ? Promise.resolve({ exitCode: 0, stdout: '', stderr: '', notFound: false })
      : run(command, args);
  expect(await reasonOf(silent.start().up(7319))).toBe('failed');
});
