import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished } from 'vitest';
import { WebSocketServer } from 'ws';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  startConnectProxy,
  startTlsUpstream,
  TEST_TLS,
} from '../../../../test/fake-provider-http/tunnel';
import { listenForDesktop, type LinkListener } from '../../host-side/link';
import {
  hasPowerShell,
  pinOf,
  smallWindowsBundle,
  windowsName,
  windowsSystem,
} from '../../hosts/posix/testing';
import { createProcInfo } from '../../processes';
import { coreLinksOf } from '../compose';
import { fakeGitConfig, fakeOsUser, openTestCore } from '../testing';
import { desktopFixture } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/**
 * Koda gets onto a Windows host and is reached there (L24b §5.13, §5.30), with its scripts in
 * PowerShell 7. The Core of the host is in this process. The program that the host starts stands
 * for it: it says the port of that Core as its own, and ends when the desktop asks for it.
 */

const VERSION = '9.9.9-test';
const root = resolve(import.meta.dirname, '../../../..');
/** `at` tells the test which folder has a Core now, and `here` is the port of that one. */
const PROGRAM = `rm -f "$run/here"
: > "$run/wants"
until [ -s "$run/here" ]; do [ -d "$run" ] || exit 0; sleep 0.05; done
printf '%s %s 0\\n' "$(cat "$run/here")" $$ > "$run/core.port"
while [ -d "$run" ] && [ ! -e "$run/core.stop" ] && [ ! -e "$run/dies" ]; do sleep 0.05; done
rm -f "$run/core.port" "$run/here" "$run/dies"
: > "$run/gone"
exit 0`;

async function windowsPair() {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'koda-win-core-')));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const bundle = smallWindowsBundle(PROGRAM);
  const vendor = await startTlsUpstream((_, response) => response.writeHead(200).end(bundle));
  const proxy = await startConnectProxy('tunnel', vendor.port);
  writeFileSync(join(temp, 'ca.pem'), TEST_TLS.cert);
  const system = await windowsSystem('powershell', {
    HTTPS_PROXY: proxy.url,
    SSL_CERT_FILE: join(temp, 'ca.pem'),
    NO_PROXY: '',
  });
  onTestFinished(async () => {
    await system.close();
    await proxy.close();
    await vendor.close();
  });

  const resourcesDir = join(temp, 'resources');
  mkdirSync(resourcesDir);
  for (const name of readdirSync(join(root, 'resources')))
    if (name !== 'build-manifest.json')
      symlinkSync(join(root, 'resources', name), join(resourcesDir, name));
  const url = `https://${TEST_TLS.host}/koda-core.zip`;
  const coreBundles = { 'win32-x64': { ...pinOf(bundle), url } };
  writeFileSync(join(resourcesDir, 'build-manifest.json'), JSON.stringify({ coreBundles }));

  const start = () => startFakeProviderServer([...defaultRoutes]);
  const t = await desktopFixture(start, undefined, undefined, undefined, () => ({
    resourcesDir,
    config: () => ({ appVersion: VERSION }),
  }))();
  const hosts = hostsOf(t);
  const fake = await hosts.server({
    ...{ home: system.home, env: system.env, handlers: [system.serve] },
    ident: 'OpenSSH_for_Windows_9.5',
  });
  const id = await hosts.add('studio', fake);
  const { namespace } = t.db.prepare('select namespace from hosts where id = ?').get(id) as {
    namespace: string;
  };
  const own = (...path: string[]) => join(system.home, '.koda', 'n', namespace, ...path);

  let running: { listener: LinkListener; core: ReturnType<typeof openTestCore> } | undefined;
  const end = () => {
    running?.listener.close();
    running?.core.close();
    running = undefined;
  };
  let over = false;
  let starts = 0;
  const watching = (async () => {
    while (!over) {
      if (existsSync(own('run/gone'))) {
        rmSync(own('run/gone'));
        end();
      }
      if (existsSync(own('run/wants'))) {
        rmSync(own('run/wants'));
        end();
        starts += 1;
        const core = openTestCore({ hostNamespace: namespace, appVersion: VERSION }, own('data'), {
          clockStart: t.clock.now() + starts,
          ports: {
            osUser: fakeOsUser({ homeDir: system.home }),
            gitConfig: fakeGitConfig(),
          },
        });
        core.core.markReady();
        const { hostSide } = core.core;
        if (!hostSide) throw new Error('not the Core of a host');
        const apart = join(temp, `run-${String(starts)}`);
        const listener = await listenForDesktop(
          { socket: join(apart, 'core.sock'), loopback: true, detach: false },
          { accept: (ws) => hostSide.accept(ws), logger: core.logger },
        );
        running = { listener, core };
        const [port = ''] = readFileSync(join(apart, 'core.port'), 'utf8').split(' ');
        writeFileSync(own('run/here'), port);
      }
      await sleep(20);
    }
  })();
  onTestFinished(async () => {
    over = true;
    await watching;
    if (existsSync(own('run'))) writeFileSync(own('run/dies'), '');
    end();
  });

  const links = coreLinksOf(t.core);
  return {
    ...{ t, id, own, hosts, fake, system, namespace, vendor },
    starts: () => starts,
    reaches: (wanted: string, step = 0) =>
      expect
        .poll(
          () => {
            t.clock.advance(step);
            return links.status(id).state;
          },
          { timeout: 90_000, interval: 50 },
        )
        .toBe(wanted),
  };
}

/** A person puts Koda on the host. Gives the steps that they see. */
async function install(p: Awaited<ReturnType<typeof windowsPair>>): Promise<string[]> {
  const { client } = p.t;
  await client.hosts.update({ id: p.id, patch: { mode: 'remote-core' } });
  await p.hosts.trust(p.id, p.fake);
  const { jobId } = (await client.hosts.installCore({ id: p.id })).value;
  const steps: string[] = [];
  for await (const frame of await client.hosts.job({ jobId })) {
    if (frame.type === 'items')
      for (const { step, error } of frame.items) {
        expect(error).toBeUndefined();
        steps.push(step);
      }
    if (frame.type === 'end') break;
  }
  await p.reaches('linked');
  return steps;
}

describe.runIf(hasPowerShell)('Koda on a Windows host', { timeout: 300_000 }, () => {
  it('L24b §5.30: is installed, is reached through its port, starts again and goes with the host', async () => {
    const p = await windowsPair();
    const { client } = p.t;
    const steps = await install(p);
    expect([...new Set(steps)]).toEqual([
      ...['connect', 'inspect', 'download', 'verify', 'unpack', 'place', 'stop', 'start'],
    ]);
    expect(p.vendor.requests).toHaveLength(1);
    expect(await client.hosts.get({ id: p.id })).toMatchObject({ coreVersion: VERSION });
    // Windows has no socket for it, so nobody tried one.
    expect(p.fake.log.requests).not.toContain('direct-streamlocal@openssh.com');
    const started = readFileSync(join(p.system.home, 'started'), 'utf8');
    expect(started).toContain(windowsName(p.own('data')));
    expect(started).toContain('--loopback');
    const key = readFileSync(p.own('data/link.key'));
    expect(key).toHaveLength(32);
    expect(p.system.ran.join('\n')).not.toContain(key.toString('base64'));

    writeFileSync(p.own('run/dies'), '');
    await p.reaches('absent');
    await p.reaches('linked', 250);
    expect(p.starts()).toBe(2);

    const { value } = await client.hosts.forget({ id: p.id });
    expect(value).toMatchObject({ removed: true });
    expect(existsSync(join(p.system.home, '.koda'))).toBe(false);
  });

  it('L24b AC 52: who listens on the port of a Core that is gone is not asked, and learns a nonce when it is', async () => {
    const p = await windowsPair();
    await install(p);
    const heard: string[] = [];
    let visits = 0;
    const stranger = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    onTestFinished(() => void stranger.close());
    stranger.on('connection', (ws) => {
      visits += 1;
      ws.on('message', (data: Buffer) => {
        heard.push(data.toString());
        // An answer as good as anybody has who does not know the key.
        const [nonceS, proofS] = ['B'.repeat(43), 'C'.repeat(43)];
        const { meta } = JSON.parse(data.toString()) as { meta: unknown };
        ws.send(JSON.stringify({ v: 1, role: 'server', nonceS, proofS, meta }));
      });
    });
    await new Promise((resolve) => stranger.once('listening', resolve));
    const { port } = stranger.address() as { port: number };
    const me = String(process.pid);

    // The Core is gone, and its port file names a port that is another program's now.
    writeFileSync(p.own('run/dies'), '');
    await p.reaches('absent');
    const [, gone = ''] = /^(\d+) /.exec(readFileSync(p.own('run/serve.pid'), 'utf8')) ?? [];
    writeFileSync(p.own('run/core.port'), `${String(port)} ${gone} 0\n`);
    await p.reaches('linked', 250);
    expect(p.starts()).toBe(2);
    expect(visits).toBe(0);

    // Also a program that has both files say its own number gets nothing.
    const began = createProcInfo().startTime(process.pid) ?? 0;
    writeFileSync(p.own('run/dies'), '');
    await p.reaches('absent');
    writeFileSync(p.own('run/serve.pid'), `${me} ${String(began)}0000\n`);
    writeFileSync(p.own('run/core.port'), `${String(port)} ${me} 0\n`);
    await expect
      .poll(
        () => {
          p.t.clock.advance(250);
          return heard.length;
        },
        { timeout: 60_000, interval: 50 },
      )
      .toBeGreaterThan(0);
    const refused = `select count(*) from events where name = 'host.link_auth_failed'`;
    await expect.poll(() => p.t.db.prepare(refused).pluck().get()).toBeGreaterThan(0);
    expect(heard).toHaveLength(visits);
    for (const one of heard)
      expect(Object.keys(JSON.parse(one) as object).sort()).toEqual([
        ...['meta', 'nonceC', 'role', 'v'],
      ]);
    for (const name of ['run/serve.pid', 'run/core.port']) rmSync(p.own(name), { force: true });
  });
});
