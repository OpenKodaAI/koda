import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { tarGz } from '../../scripts/host-bundle/archive';
import { TEST_TLS } from '../fake-provider-http/tunnel';
import { docker, dockerOk } from './docker';

/**
 * The image of the relay with a real reverse proxy in front (L24 §5.8). Neither container has a network:
 * the proxy shares the loopback of the relay, as on the server of a person, and the test comes in
 * through `docker exec`. The settings of the proxy are those of the README, with another name.
 */

const SECONDS = 1_700_000_000;
const README = join(import.meta.dirname, '../../packages/relay/README.md');
const NAME = 'relay.example.com';
function block(language: string): string {
  const fence = new RegExp('```' + language + '\\n([\\s\\S]+?)```');
  const text = fence.exec(readFileSync(README, 'utf8'))?.[1];
  if (!text?.includes(NAME)) throw new Error(`The README has no settings for ${language}`);
  return text;
}

export const PROXIES = {
  nginx: {
    image:
      'nginx:1.30-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce',
    settings: () => block('nginx').replace(NAME, TEST_TLS.host),
    at: '/etc/nginx/conf.d/default.conf',
    certificate: '/etc/koda-relay',
    check: ['nginx', '-t'],
  },
  caddy: {
    image: 'caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0',
    // There is no authority here that could give it a certificate.
    settings: () =>
      block('caddyfile').replace(
        `${NAME} {`,
        `${TEST_TLS.host} {\n    tls /etc/caddy/fullchain.pem /etc/caddy/privkey.pem`,
      ),
    at: '/etc/caddy/Caddyfile',
    certificate: '/etc/caddy',
    check: ['caddy', 'validate', '--config', '/etc/caddy/Caddyfile'],
  },
} as const;
export type Proxy = keyof typeof PROXIES;

/** From the folder of the packed relay. Every file is there, so nothing runs while it is built. */
export async function buildRelay(home: string): Promise<string> {
  const tag = 'koda-relay-test';
  await dockerOk(['build', '--network=none', `--tag=${tag}`, home]);
  return tag;
}

/** One connection to the port of the proxy, over the pipes of `docker exec`. */
const PIPE = `const s = require('node:net').connect(443, '127.0.0.1');
s.on('error', () => process.exit(0)); s.on('close', () => process.exit(0));
process.stdin.pipe(s); s.pipe(process.stdout);`;

/** Both are containers that just started. Ends when each of them takes connections. */
const LISTENS = `const until = Date.now() + 30_000;
const open = (port) => new Promise((done) => {
  const s = require('node:net').connect(port, '127.0.0.1');
  s.on('connect', () => (s.destroy(), done(true))); s.on('error', () => done(false));
});
(async () => {
  for (const port of [8443, 443])
    while (!(await open(port))) {
      if (Date.now() > until) throw new Error('nobody listens on ' + port);
      await new Promise((again) => setTimeout(again, 50));
    }
})();`;

/** Each connection to this port of 127.0.0.1 ends at the proxy. */
async function wayIn(relay: string, port: number) {
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    const pipe = spawn('docker', ['exec', '--interactive', relay, 'node', '-e', PIPE], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const end = () => {
      open.delete(socket);
      socket.destroy();
      pipe.stdin.end();
    };
    for (const one of [socket, pipe.stdin, pipe.stdout, pipe]) one.on('error', end);
    socket.on('close', end);
    pipe.on('close', end);
    socket.pipe(pipe.stdin);
    pipe.stdout.pipe(socket);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    close() {
      for (const socket of open) socket.destroy();
      server.close();
    },
  };
}

export async function relayBehind(
  proxy: Proxy,
  { image, room, port }: { image: string; room: string; port: number },
) {
  const { image: front, settings, at, certificate, check } = PROXIES[proxy];
  const made: string[] = [];
  const start = async (args: string[]) => {
    const id = (await dockerOk(args)).trim();
    made.push(id);
    return id;
  };
  const remove = () => docker(['rm', '--force', ...made.reverse()]);
  try {
    const relay = await start([
      ...['run', '--detach', '--network=none', '--read-only', '--cap-drop=ALL'],
      ...['--security-opt=no-new-privileges', image, '--room', room, '--behind-proxy'],
    ]);
    const before = await start(['create', `--network=container:${relay}`, front]);
    // From an archive on its input, `docker cp` makes the folders too and needs none of this computer.
    const entries = Object.entries({
      [at]: settings(),
      [`${certificate}/fullchain.pem`]: TEST_TLS.cert,
      [`${certificate}/privkey.pem`]: TEST_TLS.key,
    }).map(([path, text]) => ({
      ...{ path: path.slice(1), data: Buffer.from(text), executable: false },
    }));
    await dockerOk(['cp', '-', `${before}:/`], gunzipSync(tarGz(entries, SECONDS)));
    await dockerOk(['start', before]);
    await dockerOk(['exec', before, ...check]);
    await dockerOk(['exec', relay, 'node', '-e', LISTENS]);
    const way = await wayIn(relay, port);
    return {
      port: way.port,
      /** What both programs wrote. */
      async said() {
        const all = await Promise.all([relay, before].map((id) => docker(['logs', id])));
        return all.map(({ out, err }) => out + err).join('\n');
      },
      /** Runs a program of Node on the server, and gives what it printed. */
      inside: (program: string) => dockerOk(['exec', '--interactive', relay, 'node', '-'], program),
      /** Stops the relay, and asks the proxy for this path as a vendor would. */
      async without(path: string) {
        await dockerOk(['stop', '--time=10', relay]);
        const ask = `echo 127.0.0.1 ${TEST_TLS.host} >>/etc/hosts
          wget -q -O - --no-check-certificate --post-data=x 'https://${TEST_TLS.host}${path}' 2>&1`;
        return (await docker(['exec', before, 'sh', '-c', ask])).out;
      },
      user: async () => (await dockerOk(['exec', relay, 'id', '-u'])).trim(),
      /** The code with which the relay ended. */
      async close() {
        way.close();
        await dockerOk(['stop', '--time=10', relay]);
        const code = await dockerOk(['inspect', '--format={{.State.ExitCode}}', relay]);
        await remove();
        return Number(code);
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}
