import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeDriver } from '../../src/core/hosts/posix/testing';
import type { HostDriver } from '../../src/core/hosts/ports';
import { program } from './program';

const namespaces = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', 'true'];
const able = process.platform === 'linux' && spawnSync('bwrap', namespaces).status === 0;

/** The one way out of a confined command on a host, with the program that leads there (L24b §5.7). */
describe.skipIf(!able)('the door of a sandbox on a host', () => {
  let t: Awaited<ReturnType<typeof fakeDriver>>;
  let driver: HostDriver;
  let work: string;
  let proxy: Server;
  let port: number;
  beforeEach(async () => {
    const helper = () => Promise.resolve(program('koda-netbridge'));
    t = await fakeDriver({ helper });
    driver = t.driver;
    work = join(realpathSync(t.host.home), 'work');
    mkdirSync(work);
    proxy = createServer((request, response) => response.end(`seen ${request.url ?? ''}\n`));
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const at = proxy.address();
    port = typeof at === 'object' && at ? at.port : 0;
  });
  afterEach(async () => {
    proxy.closeAllConnections();
    proxy.close();
    await t.close();
  });

  /** The door is there before the command, as its folder is one that the sandbox takes in. */
  const start = async (script: string) => {
    const id = t.ids.next('prc');
    const door = await driver.boxes.door(id, port);
    const command = await driver.boxes.confined(
      id,
      { argv: ['/bin/sh', '-c', script], cwd: work, env: {} },
      {
        fence: {
          read: ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc'],
          write: [work],
          denied: [join(work, '../.koda')],
          kept: [],
        },
        way: { door: 3128 },
      },
    );
    const job = await driver.start(id, command, {});
    const ended = Promise.all([text(job.stdout), text(job.stderr), job.ended]).then(
      ([out, err, { code }]) => ({ out, err, code }),
    );
    return { id, door, ended };
  };
  const ask = (path: string) =>
    `curl -sS --max-time 5 -x http://127.0.0.1:3128 http://site.test${path}`;

  it('L24b AC 21: leads to the port of this computer and nowhere else', async () => {
    expect(await driver.boxes.relay()).toBe(true);
    const direct = `curl -s --max-time 2 127.0.0.1:${port} || echo none`;
    const { id, door, ended } = await start(`${ask('/a')}; ${ask('/b')}; ${direct}; exit 6`);
    expect(await ended).toEqual({
      out: 'seen http://site.test/a\nseen http://site.test/b\nnone\n',
      err: '',
      code: 6,
    });
    await door.close();
    await driver.discard([id]);
  });

  it('is shut while this computer is away, and leads there again after', async () => {
    const quiet = '2> /dev/null';
    const { id, door, ended } = await start(
      `${ask('/one')}; : > ready; while [ ! -f shut ]; do sleep 0.05; done
${ask('/two')} ${quiet} || echo shut; : > said; until ${ask('/three')} ${quiet}; do sleep 0.1; done`,
    );
    const there = (name: string) => expect.poll(() => existsSync(join(work, name))).toBe(true);
    await there('ready');
    await door.close();
    writeFileSync(join(work, 'shut'), '');
    await there('said');
    const again = await driver.boxes.door(id, port);
    expect(await ended).toEqual({
      out: 'seen http://site.test/one\nshut\nseen http://site.test/three\n',
      err: '',
      code: 0,
    });
    await again.close();
  });
});
