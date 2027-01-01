import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import WebSocket from 'ws';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL } from './m4-fixture';
import { twoCores } from './m10-two-cores-fixture';

/** The desktop and the Core of an SSH host, both real (R4471). */

const pair = twoCores(() => startFakeProviderServer([...defaultRoutes]));

/** The next `hello` is the first thing that names a run or a setting. */
const audits = (db: { prepare(sql: string): { all(): unknown[] } }) =>
  db.prepare(`select payload from events where name = 'host.link_auth_failed' order by seq`).all();

// Each test boots two Cores and a server.
const TIME = { timeout: 30_000 };

describe.skipIf(process.platform === 'win32')('the link with the Core of an SSH host', TIME, () => {
  it('L24b §5.13, §5.14: starts the Core that is not there, and both know each other then', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    expect(p.starts()).toEqual([`serve --data-dir ${p.space}/data --socket ${p.socket} --detach`]);
    const session = p.cores().current(p.id);
    await session?.ready;
    expect(await session?.call.system.v1.version({})).toMatchObject({ coreVersion: '9.9.9-test' });
    // Ours alone, in a folder of ours (L24b §2.6).
    expect(statSync(p.socket).mode & 0o777).toBe(0o600);
    expect(statSync(join(p.space, 'run')).mode & 0o777).toBe(0o700);
    const known = p.cores().sync.get(p.id);
    expect(known).toMatchObject({ remote_change_seq: 0, last_sync_at: p.t.clock.now() });
    expect(
      p.host.core.db.conn
        .prepare(`select value from link_state where key = 'maxOfflineMs'`)
        .pluck()
        .get(),
    ).toBe(String(24 * 3_600_000));
  });

  it('L24b §5.13: the Core there finds the programs that its user has in a terminal', async () => {
    const p = await pair();
    writeFileSync(join(p.home, '.profile'), `PATH="$HOME/it's mine/bin:$PATH"\n`);
    await p.trust();
    await p.reaches('linked');
    expect(p.lines('searched')).toEqual([expect.stringContaining(`${p.home}/it's mine/bin:/`)]);
  });

  it('L24b §5.14: a host that forwards no sockets is reached through its port', async () => {
    const p = await pair({ server: { forwarding: { streamLocal: false } } });
    await p.trust();
    await p.reaches('linked');
    const serve = `serve --data-dir ${p.space}/data --socket ${p.socket}`;
    expect(p.starts()).toEqual([`${serve} --detach`, `${serve} --loopback --detach`]);
    expect(existsSync(p.socket)).toBe(false);
  });

  it('L24b §5.13: a home folder that is too long for a socket has a port after one start', async () => {
    const p = await pair({ homeName: 'long'.repeat(20) });
    await p.trust();
    await p.reaches('linked');
    expect(p.starts()).toEqual([`serve --data-dir ${p.space}/data --socket ${p.socket} --detach`]);
    expect(existsSync(p.socket)).toBe(false);

    // The next link asks for the port too, and starts nothing.
    p.server.link.cut();
    await p.reaches('absent');
    p.server.link.restore();
    await p.reaches('linked', 1_000);
    expect(p.starts()).toHaveLength(1);
  });

  it('L24b AC 88: who only opens the socket neither quiesces the host nor takes the link', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    p.server.link.cut();
    await p.reaches('absent');
    p.server.link.restore();

    const liar = new WebSocket('ws://koda.invalid/', {
      createConnection: () => connect(p.socket),
    });
    onTestFinished(() => liar.terminate());
    await new Promise((resolve) => liar.once('open', resolve));
    const closed = new Promise<number>((resolve) => liar.once('close', resolve));
    const answered = new Promise<Buffer>((resolve) => liar.once('message', resolve));
    const meta = { contractMajor: 999, schemaVersion: '20990101000000_later' };
    liar.send(JSON.stringify({ v: 1, role: 'client', nonceC: 'A'.repeat(43), meta }));
    await answered;

    await p.reaches('linked', 1_000);
    expect(p.host.core.db.conn.prepare('select * from autonomy_state').all()).not.toContainEqual(
      expect.objectContaining({ key: 'quiesced', value: '1' }),
    );
    p.host.clock.advance(5_000);
    expect(await closed).toBe(4401);
  });

  it('L24b AC 94: a link that nobody closed on the host is replaced, not in the way', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    const before = p.cores().current(p.id);
    const seen: string[] = [];
    p.cores().onStatus((_, now) => void seen.push(now.state));
    p.server.link.lose();
    await p.reaches('absent');
    expect(before?.signal.aborted).toBe(true);

    // Two seconds later the network is back. The host finds out by its own ping.
    let waited = 0;
    await expect
      .poll(
        () => {
          p.t.clock.advance(500);
          p.host.clock.advance(500);
          waited += 500;
          return p.link().state;
        },
        { ...POLL, interval: 50 },
      )
      .toBe('linked');
    expect(waited).toBeLessThanOrEqual(12_000);
    expect(seen).not.toContain('busy');
  });

  it('L24b AC 94: the Core of the host dies, and the back-off timer starts another one', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    const seen: string[] = [];
    p.cores().onStatus((_, now) => void seen.push(now.state));
    p.kill();
    await p.reaches('absent');
    expect(p.starts()).toHaveLength(1);
    await p.reaches('linked', 250);
    expect(p.starts()).toHaveLength(2);
    expect(seen).toEqual(['absent', 'probing', 'starting', 'probing', 'handshaking', 'linked']);
    expect(p.host.core.boot.previousShutdown).toBe('running');
  });

  it('L24b AC 78: a listener that does not know the key hears a nonce and nothing else', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    p.kill();
    await p.reaches('absent');
    const heard: string[] = [];
    const { WebSocketServer } = await import('ws');
    const { createServer } = await import('node:http');
    const server = createServer();
    const fake = new WebSocketServer({ server });
    fake.on('connection', (ws) =>
      ws.on('message', (data: Buffer) => {
        heard.push(data.toString('utf8'));
        const meta = { contractMajor: 11, schemaVersion: '1' };
        ws.send(JSON.stringify({ nonceS: 'B'.repeat(43), meta, proof: 'C'.repeat(43) }));
      }),
    );
    await new Promise<void>((resolve) => server.listen(p.socket, resolve));
    onTestFinished(() => {
      for (const ws of fake.clients) ws.terminate();
      server.close();
    });
    await expect
      .poll(() => {
        p.t.clock.advance(250);
        return p.link().error;
      }, POLL)
      .toBe('host.link_auth_failed');
    for (const text of heard)
      expect(Object.keys(JSON.parse(text) as object).sort()).toEqual([
        'meta',
        'nonceC',
        'role',
        'v',
      ]);
    const key = readFileSync(join(p.space, 'data/link.key'));
    expect(heard.join('')).not.toContain(key.toString('base64'));
    expect(audits(p.t.db)).toContainEqual({
      payload: JSON.stringify({ hostId: p.id, side: 'host' }),
    });
  });

  it('L24b §4.4: three starts that fail are enough, and a person can ask again', async () => {
    const p = await pair();
    p.broken(true);
    await p.trust();
    await p.reaches('core_down', 250);
    expect(p.starts()).toHaveLength(3);
    p.t.clock.advance(120_000);
    expect(p.link()).toEqual({ state: 'core_down', error: 'host.core_down' });
    // The SSH link is there, so only this says why nothing of the host moves (R5030).
    const shown = async () => {
      const row = (await p.t.client.hosts.list({})).find(({ id }) => id === p.id);
      return { link: row?.linkState, error: row?.error?.key };
    };
    expect(await shown()).toEqual({ link: 'online', error: 'host.core_down' });
    const feed = p.t.db.prepare(
      `select coalesce(max(change_seq), 0) from change_feed where topic = 'hosts'`,
    );
    const before = Number(feed.pluck().get());
    p.broken(false);
    await p.t.client.hosts.connect({ id: p.id });
    await p.reaches('linked');
    expect(await shown()).toEqual({ link: 'online' });
    expect(Number(feed.get())).toBeGreaterThan(before);
  });

  it('L24b §5.26: the kill switch of the desktop goes to the host and comes off again', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    const { call } = p.cores().current(p.id) ?? {};
    expect(await call?.hostlink.killSwitch({ engaged: true })).toEqual({
      ok: true,
      pausedRunIds: [],
    });
    const engaged = () =>
      p.host.core.db.conn.prepare('select kill_engaged from guardrail_state').pluck().get();
    expect(engaged()).toBe(1);
    await call?.hostlink.killSwitch({ engaged: false });
    expect(engaged()).toBe(0);
  });

  it('L24b §5.13: the desktop can end the Core of a host', async () => {
    const p = await pair();
    await p.trust();
    await p.reaches('linked');
    expect(existsSync(p.socket)).toBe(true);
    const over = new Promise<boolean>((resolve) => p.host.core.hostSide?.onExit(resolve));
    await p.cores().current(p.id)?.call.hostlink.shutdown({ drain: true });
    p.host.clock.advance(0);
    expect(await over).toBe(true);
  });
});
