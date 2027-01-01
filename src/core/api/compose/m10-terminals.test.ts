import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { gone } from '../../../../test/fixtures/processes';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { desktopFixture, POLL } from './m4-fixture';
import { statusWindow } from './m8-status-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** Terminals on an SSH host in the composed Core (L24b §5.7, L20 §5.13). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const size = { cols: 80, rows: 24 };
const repoId = 'rep_01JF0000000000000000000000';
const worktreeId = 'wtr_01JF0000000000000000000000';
const read = (url: string) =>
  new Promise<string>((resolve, reject) => {
    get(url, (answer) => {
      let text = '';
      answer.on('data', (part: Buffer) => (text += part.toString())).on('end', () => resolve(text));
    }).on('error', reject);
  });
const tmux = (...args: string[]) => spawnSync('tmux', args, { encoding: 'utf8' });

async function open() {
  const t = await desktop();
  const hosts = hostsOf(t);
  const home = shortFolder('koda-host-');
  const fake = await hosts.server({ home });
  const id = await hosts.add('studio', fake);
  onTestFinished(() => {
    for (const row of t.db.prepare('select id from terminals').pluck().all() as string[])
      tmux('kill-session', '-t', `=koda-${row}`);
    rmSync(home, { recursive: true, force: true });
  });
  await hosts.trust(id, fake);
  await expect
    .poll(async () => {
      t.clock.advance(0);
      return (await t.client.hosts.get({ id })).capabilities?.tmux;
    }, POLL)
    .toBe(true);
  const root = join(home, 'work');
  mkdirSync(root);
  t.db
    .prepare(
      `insert into repos (id, path, name, owner, object_format, default_branch, host_id, created_at,
         updated_at) values (?, ?, 'project', 'local', 'sha1', 'main', ?, 0, 0)`,
    )
    .run(repoId, root, id);
  t.db
    .prepare(
      `insert into worktrees (id, repo_id, name, path, branch, base_branch, origin_kind, is_primary,
         state, created_at, updated_at) values (?, ?, 'main', ?, 'main', 'main', 'primary', 1, 'ready', 0, 0)`,
    )
    .run(worktreeId, repoId, root);
  /** The clock of the desktop goes on while something is under way. */
  async function during<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    const end = () => {
      settled = true;
    };
    work.then(end, end);
    await expect
      .poll(() => {
        if (!settled) t.clock.advance(50);
        return settled;
      }, POLL)
      .toBe(true);
    return work;
  }
  const start = async () =>
    (await during(t.client.code.createTerminal({ ...size, worktreeId }))).value;
  const close = (terminal: { id: `trm_${string}` }) =>
    during(t.client.code.closeTerminal({ id: terminal.id }));
  const type = (terminal: { id: `trm_${string}` }, line: string) =>
    t.client.code.writeTerminal({ id: terminal.id, data: `${line}\r` });
  const state = ({ id: terminal }: { id: string }) => {
    t.clock.advance(0);
    return t.db.prepare('select state from terminals where id = ?').pluck().get(terminal);
  };
  const file = (name: string) => {
    t.clock.advance(0);
    const path = join(root, name);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  return { t, hosts, fake, id, root, start, close, type, state, file, during };
}

describe.skipIf(process.platform === 'win32' || tmux('-V').status !== 0)(
  'a terminal on an SSH host',
  () => {
    it('L20 AC 20: lives in tmux there, and comes back with the link', async () => {
      const { t, hosts, fake, id, root, start, close, type, state, file } = await open();
      const terminal = await start();
      expect(terminal).toMatchObject({ hostId: id, cwd: root, state: 'running' });
      await type(terminal, 'echo $$ > before');
      await expect.poll(() => file('before'), POLL).toMatch(/^\d+\n$/);
      fake.link.cut();
      await expect.poll(() => state(terminal), POLL).toBe('lost');
      await expect(type(terminal, 'echo no')).rejects.toMatchObject({ code: 'terminal.lost' });
      fake.link.restore();
      await expect
        .poll(async () => {
          t.clock.advance((await hosts.state(id)) === 'backoff' ? 5_000 : 50);
          return state(terminal);
        }, POLL)
        .toBe('running');
      await type(terminal, 'echo $$ > after');
      await expect.poll(() => file('after'), POLL).toBe(file('before'));
      await close(terminal);
      expect(tmux('has-session', '-t', `=koda-${terminal.id}`).status).not.toBe(0);
    });

    it('R5657: ends when Koda is taken off its host', async () => {
      const { t, id, start, type, file, during } = await open();
      const terminal = await start();
      await type(terminal, 'echo $$ > shell');
      await expect.poll(() => file('shell'), POLL).toMatch(/^\d+\n$/);
      const { value } = await during(t.client.hosts.forget({ id }));
      expect(value).toMatchObject({ removed: true });
      expect(await gone(Number(file('shell')))).toBe(true);
      expect(tmux('has-session', '-t', `=koda-${terminal.id}`).status).not.toBe(0);
      expect(t.db.prepare('select count(*) from terminals').pluck().get()).toBe(0);
    });

    it('L24b §7: only the start by a person is in the log, with their name', async () => {
      const { t, id, root, start, close } = await open();
      const terminal = await start();
      await close(terminal);
      const rows = t.db
        .prepare("select principal, payload from events where name = 'host.exec'")
        .all() as { principal: string; payload: string }[];
      expect(
        rows.map(({ principal, payload }) => ({ principal, ...(JSON.parse(payload) as object) })),
      ).toEqual([
        expect.objectContaining({
          principal: 'local-desktop',
          hostId: id,
          argv0: 'tmux',
          cwd: root,
        }),
      ]);
    });

    it('L24b §5.9: finds a server of the terminal, and the browser reaches it through Koda', async () => {
      const { t, id, start, type, file } = await open();
      const bar = await statusWindow(t);
      const terminal = await start();
      const listen =
        'const s = require("http").createServer((_, r) => r.end("from there")); ' +
        's.listen(0, "127.0.0.1", () => require("fs").writeFileSync("port", String(s.address().port)))';
      await type(terminal, `${process.execPath} -e '${listen}'`);
      await expect.poll(() => file('port'), POLL).not.toBe('');
      const port = Number(file('port'));
      const ports = () => bar.now().ports ?? [];
      await expect
        .poll(() => {
          t.clock.advance(500);
          return ports();
        }, POLL)
        .toEqual([expect.objectContaining({ port, hostId: id, label: 'studio · node · main' })]);
      const { call } = t.hostBridge;
      let url = '';
      vi.spyOn(t.hostBridge, 'call').mockImplementation((method, params) => {
        if (method !== 'os.openExternal') return call(method, params as never);
        ({ url } = params as unknown as { url: string });
        return Promise.resolve({ ok: true } as never);
      });
      await t.client.status.openPort({ port, hostId: id });
      await bar.shows({
        terminals: 1,
        ports: [expect.objectContaining({ port, localUrl: url }) as never],
      });
      expect(await read(url)).toBe('from there');
    });

    it('L24b §5.7: a tab is there again after a restart of the Core, and its host with it', async () => {
      const { t, hosts, id, start, type, state, file } = await open();
      const terminal = await start();
      await type(terminal, 'echo $$ > before');
      await expect.poll(() => file('before'), POLL).toMatch(/^\d+\n$/);
      await t.restart();
      await expect
        .poll(() => {
          t.clock.advance(50);
          return state(terminal);
        }, POLL)
        .toBe('running');
      expect(await hosts.state(id)).toBe('online');
      await type(terminal, 'echo $$ > after');
      await expect.poll(() => file('after'), POLL).toBe(file('before'));
    });
  },
);
