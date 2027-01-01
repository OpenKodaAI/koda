import { createHmac } from 'node:crypto';
import { connect } from 'node:net';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  makeSshKey,
  startFakeAgent,
  startFakeSsh,
  type FakeSsh,
  type FakeSshOptions,
} from '../../../../test/fake-ssh';
import { KodaError } from '../../kernel';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { hostRig, type HostRig } from '../registry/testing';
import { POSIX_COMMAND, runScript } from '../script';
import { commandHash, UNUSED_MS } from '.';

const DAY = 24 * 3_600_000;
let t: MigratedTestDb;
let rig: HostRig;
const closers: (() => Promise<void> | void)[] = [];
beforeEach(() => {
  t = migratedTestDb();
  rig = hostRig(t);
});
afterEach(async () => {
  rig.links.stop();
  for (const close of closers.splice(0)) await close();
  t.close();
});

async function server(options: Partial<FakeSshOptions> = {}): Promise<FakeSsh> {
  const fake = await startFakeSsh({ users: rig.users, ...options });
  closers.push(() => fake.close());
  return fake;
}
const at = ({ host, port }: FakeSsh) => ({ address: host, port });
/** A host whose key a person confirmed. */
function known(name: string, fake: FakeSsh, values: Parameters<HostRig['add']>[1] = {}) {
  const id = rig.add(name, { ...at(fake), ...values });
  rig.trust(id, fake);
  return id;
}
/** Its login is a password that the vault has. */
function withPassword(name: string, fake: FakeSsh) {
  const secret = `sec_${name}`;
  t.db.write(({ conn }) => {
    conn
      .prepare(
        `insert or ignore into vault_keys (id, wrap_method, wrapped_key, check_value, created_at)
         values ('vk_1', 'safe-storage', x'00', x'00', 1)`,
      )
      .run();
    conn
      .prepare(
        `insert into secrets (id, kind, label, key_id, nonce, ciphertext, created_at, updated_at)
         values (?, 'password', 'k', 'vk_1', x'01', x'00', 1, 1)`,
      )
      .run(secret);
  });
  const id = known(name, fake, { auth: 'password', key_path: null });
  t.db.write((tx) => rig.rows.update(tx, id, { password_secret: secret }));
  return id;
}
const alias = (name: string, more = {}) =>
  rig.add(name, {
    ssh_config_alias: name,
    username: null,
    auth: 'agent',
    key_path: null,
    ...more,
  });
const block = (id: string) => rig.rows.get(id).link_block;
const state = (id: string) => rig.links.status(id).state;
const echo = (id: string) =>
  rig.links
    .need(id)
    .then((link) => runScript(link.exec, POSIX_COMMAND, 'echo ahoy', { timeoutMs: 1e4 }, t.clock))
    .then(({ stdout }) => stdout);
const line = (host: string, { hostKey }: FakeSsh) => `${host} ${hostKey.publicKey}\n`;

describe('the key of a host', () => {
  it('L24b AC 2: another key than the confirmed one blocks, and no login is tried', async () => {
    const fake = await server();
    const id = known('box', fake);
    rig.trust(id, { hostKey: makeSshKey() });
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.key_mismatch' });
    expect(state(id)).toBe('blocked');
    expect(rig.told('host.key_mismatch')).toHaveLength(1);
    // What was on the screen is the key that a person can say yes to.
    expect(rig.links.shown(id)?.sha256).toBe(fake.hostKey.fingerprint);
    await expect(rig.links.connect(id, undefined)).rejects.toMatchObject({
      code: 'host.key_mismatch',
    });
    expect(fake.log.auth).toEqual([]);
    expect(fake.link.total()).toBe(1);

    rig.trust(id, fake);
    rig.links.trusted(id);
    expect(await echo(id)).toBe('ahoy\n');
  });

  it('L24b AC 3: a key that known_hosts has needs no question', async () => {
    const fake = await server();
    const salt = Buffer.alloc(20, 7);
    const name = createHmac('sha1', salt).update('box-alias').digest('base64');
    rig.file('known_hosts', line(`|1|${salt.toString('base64')}|${name}`, fake));
    rig.file(
      'config',
      `Host box\n HostName ${fake.host}\n Port ${fake.port}\n User ada\n HostKeyAlias box-alias\n IdentityFile ${rig.keyPath}\n`,
    );
    const id = alias('box');
    expect(await echo(id)).toBe('ahoy\n');
    expect(rig.rows.get(id)).toMatchObject({
      host_key_sha256: fake.hostKey.fingerprint,
      host_key_confirmed_at: t.clock.now(),
      platform: 'posix',
    });
  });

  it('L24b AC 97: a revoked key and an authority that signs are no match', async () => {
    const fake = await server();
    const name = `[${fake.host}]:${fake.port}`;
    rig.file('known_hosts', `@cert-authority ${line(name, fake)}`);
    const id = rig.add('box', at(fake));
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.untrusted_key' });
    expect(state(id)).toBe('awaiting_trust');

    rig.file('known_hosts', `${line(name, fake)}@revoked ${line('*', fake)}`);
    rig.links.edited(id);
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.key_mismatch' });
    expect(state(id)).toBe('blocked');
    expect(fake.log.auth).toEqual([]);
  });

  it('L24b AC 97: a jump host with another key blocks its target until it is trusted', async () => {
    const [jump, target] = [await server(), await server()];
    const front = known('front', jump);
    rig.trust(front, { hostKey: makeSshKey() });
    const id = known('back', target, { jump_host_id: front });
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.key_mismatch' });
    expect(rig.links.status(id)).toEqual({
      state: 'blocked',
      error: 'host.key_mismatch',
      via: front,
    });
    // The reason is in the row of the jump host. A restart asks it again, and opens no socket.
    expect([block(front), block(id)]).toEqual(['key_mismatch', null]);
    const dialed = rig.dials.length;
    rig.restart();
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.key_mismatch' });
    expect(rig.dials).toHaveLength(dialed);
    expect([jump.log.auth, target.log.auth]).toEqual([[], []]);

    rig.trust(front, jump);
    rig.links.trusted(front);
    await expect.poll(() => state(front)).toBe('online');
    expect(rig.links.status(id)).toEqual({ state: 'idle', error: null, via: null });
    expect(await echo(id)).toBe('ahoy\n');
  });
});

describe('the way to a host', () => {
  it('L24b AC 4: a ProxyCommand runs only as it was confirmed', async () => {
    const fake = await server();
    const text = (command: string) =>
      `Host box\n HostName inner.test\n User ada\n IdentityFile ${rig.keyPath}\n ProxyCommand ${command}\n`;
    rig.file('config', text('cloud ssh --to %h'));
    const id = alias('box');
    rig.trust(id, fake);
    await expect(rig.links.need(id)).rejects.toMatchObject({
      code: 'host.proxy_command_unconfirmed',
    });
    expect(state(id)).toBe('needs_user');
    expect(rig.spawned).toEqual([]);

    rig.state.child = () => {
      const socket = connect(fake.port, fake.host);
      const exited = new Promise<{ exitCode: number; signal: null }>((done) =>
        socket.once('close', () => done({ exitCode: 0, signal: null })),
      );
      return {
        pid: 1,
        processId: 'prc_x',
        stdin: socket,
        stdout: socket.pipe(new PassThrough()),
        stderr: null,
        exited,
        kill: () => socket.destroy(),
        stop: () => Promise.resolve({ escalated: !socket.destroy() }),
      };
    };
    const confirm = (command: string) =>
      t.db.write((tx) => rig.rows.update(tx, id, { proxy_command_sha256: commandHash(command) }));
    confirm('cloud ssh --to inner.test');
    rig.links.edited(id);
    expect(await echo(id)).toBe('ahoy\n');
    expect(rig.spawned.map(({ command, args }) => [command, args])).toEqual([
      ['/bin/sh', ['-c', 'exec cloud ssh --to inner.test']],
    ]);

    rig.links.disconnect(id);
    rig.file('config', text('cloud ssh --all --to %h'));
    await expect(rig.links.need(id)).rejects.toMatchObject({
      code: 'host.proxy_command_unconfirmed',
    });
    expect(state(id)).toBe('needs_user');
    expect(rig.told('host.needs_user').at(-1)).toMatchObject({ reason: 'proxy-command' });
    expect(rig.spawned).toHaveLength(1);
  });

  it('L24b AC 5: the agent of the file is used, and not the one of the environment', async () => {
    const [own, other] = [await startFakeAgent([rig.pair]), await startFakeAgent([rig.pair])];
    closers.push(own.close, other.close);
    const fake = await server();
    rig.state.env['SSH_AUTH_SOCK'] = other.path;
    rig.file(
      'config',
      `Host box\n HostName ${fake.host}\n Port ${fake.port}\n User ada\n IdentityAgent ${own.path}\n`,
    );
    const id = alias('box');
    rig.trust(id, fake);
    expect(await echo(id)).toBe('ahoy\n');
    expect(own.requests.map(({ kind }) => kind)).toContain('sign');
    expect(other.requests).toEqual([]);
  });

  it('L24b AC 6: a ProxyJump makes a hidden host whose key is checked like any other', async () => {
    const [jump, target] = [await server(), await server()];
    rig.file(
      'config',
      `Host box\n HostName ${target.host}\n Port ${target.port}\n User ada\n IdentityFile ${rig.keyPath}\n ProxyJump ada@front\n` +
        `Host front\n HostName ${jump.host}\n Port ${jump.port}\n IdentityFile ${rig.keyPath}\n`,
    );
    const id = alias('box');
    rig.trust(id, target);
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.untrusted_key' });
    const front = rig.rows.all().find(({ hidden }) => hidden);
    if (!front) throw new Error('no hidden host');
    expect(front).toMatchObject({ name: 'front', ssh_config_alias: 'front', username: 'ada' });
    expect(rig.links.status(id)).toMatchObject({ state: 'awaiting_trust', via: front.id });
    expect(rig.links.shown(front.id)?.sha256).toBe(jump.hostKey.fingerprint);
    expect([jump.log.auth, target.link.total()]).toEqual([[], 0]);

    rig.trust(front.id, jump);
    rig.links.trusted(front.id);
    await expect.poll(() => state(front.id)).toBe('online');
    expect(await echo(id)).toBe('ahoy\n');
    expect(jump.log.forwards).toEqual([{ host: target.host, port: target.port }]);
    // The next attempt finds the same row.
    rig.links.disconnect(id);
    await rig.links.need(id);
    expect(rig.rows.all().filter(({ hidden }) => hidden)).toHaveLength(1);
  });

  it('L24b AC 19: two jump hosts lead to the third, and a circle is refused', async () => {
    const [one, two, three] = [await server(), await server(), await server()];
    const first = known('one', one);
    const second = known('two', two, { jump_host_id: first });
    const third = known('three', three, { jump_host_id: second });
    expect(await echo(third)).toBe('ahoy\n');
    expect([one, two].map(({ log }) => log.forwards.at(-1)?.port)).toEqual([two.port, three.port]);
    expect(rig.dials).toHaveLength(1);

    rig.restart();
    t.db.write((tx) => rig.rows.update(tx, first, { jump_host_id: third as never }));
    await expect(rig.links.need(third)).rejects.toMatchObject({ code: 'host.jump_cycle' });
    expect(rig.dials).toHaveLength(1);
  });
});

describe('when a link is made and when it ends', () => {
  it('L24b AC 13: a refused login is not tried again before a person acts', async () => {
    const fake = await server({ users: {} });
    const id = known('box', fake);
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.auth_failed' });
    expect(block(id)).toBe('auth_failed');
    const tries = fake.link.total();
    const refused = async () => {
      await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.auth_failed' });
      expect([state(id), fake.link.total()]).toEqual(['failed', tries]);
    };
    await refused();
    rig.links.hold(id);
    t.clock.advance(DAY);
    rig.links.nudge();
    await refused();
    // Neither the end of the Core nor a disconnect is a person who acts.
    rig.restart();
    await refused();
    rig.links.disconnect(id);
    await refused();

    await expect(rig.links.connect(id, undefined)).rejects.toMatchObject({
      code: 'host.auth_failed',
    });
    expect(fake.link.total()).toBe(tries + 1);
    rig.links.edited(id);
    expect([state(id), block(id)]).toEqual(['idle', null]);
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.auth_failed' });
    expect(fake.link.total()).toBe(tries + 2);
  });

  it('L24b AC 13: so do a changed key and a host that needs a person', async () => {
    const fake = await server();
    const changed = known('changed', fake);
    rig.trust(changed, { hostKey: makeSshKey() });
    const asks = known('asks', fake, { auth: 'password', key_path: null });
    const codes = { [changed]: 'host.key_mismatch', [asks]: 'host.secret_missing' };
    for (const [id, code] of Object.entries(codes))
      await expect(rig.links.need(id)).rejects.toMatchObject({ code });
    expect([block(changed), block(asks)]).toEqual(['key_mismatch', 'needs_user']);
    const tries = fake.link.total();
    for (const again of [() => rig.restart(), () => rig.links.disconnect(changed)]) {
      again();
      for (const [id, code] of Object.entries(codes))
        await expect(rig.links.need(id)).rejects.toMatchObject({ code });
    }
    expect(fake.link.total()).toBe(tries);
    expect(fake.log.auth.filter(({ method }) => method !== 'none')).toEqual([]);
  });

  it.each(['vault.locked', 'vault.unreadable', 'vault.unavailable'] as const)(
    'L24b §6: %s ends the attempt as one that needs a person, and no timer tries again (R5765)',
    async (code) => {
      const fake = await server();
      const id = withPassword('box', fake);
      rig.state.vault = () => {
        throw new KodaError(code);
      };
      await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.secret_missing' });
      expect([state(id), block(id)]).toEqual(['needs_user', 'needs_user']);
      const tries = fake.link.total();
      rig.links.hold(id);
      t.clock.advance(DAY);
      rig.links.nudge();
      expect([state(id), fake.link.total()]).toEqual(['needs_user', tries]);
    },
  );

  it('L24b §4.1: a vault that opens lets the hosts go on that needed a secret of it (R5765)', async () => {
    const fake = await server({ users: { ada: { password: 'hunter2' } } });
    const held = withPassword('held', fake);
    const idle = withPassword('idle', fake);
    const none = known('none', fake, { auth: 'password', key_path: null });
    rig.state.vault = () => {
      throw new KodaError('vault.locked');
    };
    rig.links.hold(held);
    for (const id of [held, idle, none])
      await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.secret_missing' });
    rig.state.vault = () => 'hunter2';
    const tries = fake.link.total();
    rig.links.unlocked();
    await expect.poll(() => state(held)).toBe('online');
    expect([block(held), state(idle), block(idle), state(none)]).toEqual([
      ...[null, 'idle', null, 'needs_user'],
    ]);
    expect(fake.link.total()).toBe(tries + 1);
  });

  it('L24b AC 14: nobody asks for it, so an idle host is left alone', async () => {
    const fake = await server();
    const id = known('box', fake);
    await rig.links.need(id);
    const seen = t.clock.now();
    rig.restart();
    rig.links.status(id);
    for (let day = 0; day < 3; day += 1) {
      t.clock.advance(DAY);
      rig.links.nudge();
    }
    expect(fake.link.total()).toBe(1);
    expect(rig.rows.get(id).last_seen_at).toBe(seen);
  });

  it('R5769: a link that ends while nothing can be written comes back', async () => {
    const fake = await server();
    const id = known('box', fake);
    rig.links.hold(id);
    await rig.links.need(id);
    const room = fullDisk(t.db);
    fake.link.cut({ refuse: true });
    await expect.poll(() => state(id)).toBe('backoff');
    fake.link.restore();
    t.clock.advance(5_000);
    await expect.poll(() => state(id)).toBe('online');
    room();
  });

  it('L24b AC 18: the waits between attempts grow as the table says', async () => {
    const fake = await server();
    const id = known('box', fake);
    const hold = rig.links.hold(id);
    fake.link.cut({ refuse: true });
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.unreachable' });
    for (const [count, seconds] of [1, 2, 4, 8, 16, 30, 60, 300, 300].entries()) {
      // Shorter and longer in turn, never by more than a fifth.
      const share = count % 2;
      rig.state.random = () => 1 - share;
      const wait = seconds * 1_000 * (share ? 1.2 : 0.8);
      await expect.poll(() => state(id)).toBe('backoff');
      const tries = rig.dials.length;
      expect(tries).toBe(count + 1);
      // The wait was fixed when the attempt before it failed.
      const due = t.clock.now() + (count === 0 ? seconds * 1_000 : wait);
      t.clock.advance(due - t.clock.now() - 1);
      expect(rig.dials).toHaveLength(tries);
      t.clock.advance(1);
      await expect.poll(() => rig.dials.length).toBe(tries + 1);
    }
    expect(rig.told('host.status_changed').at(-1)).toMatchObject({ to: 'offline' });
    // Without anybody who waits it is no more than a host that is not connected.
    hold.release();
    await expect.poll(() => state(id)).toBe('idle');
    t.clock.advance(DAY);
    expect(rig.dials).toHaveLength(10);
  });

  it('L24b AC 109: ten minutes after the last use the link ends', async () => {
    const fake = await server();
    const id = known('box', fake);
    const link = await rig.links.need(id);
    t.clock.advance(UNUSED_MS - 1);
    const channel = await link.exec('cat', { class: 'short' });
    t.clock.advance(UNUSED_MS);
    expect(state(id)).toBe('online');
    channel.stdout.resume();
    channel.stdin.end();
    await channel.exited;
    t.clock.advance(UNUSED_MS - 1);
    expect(state(id)).toBe('online');
    t.clock.advance(1);
    expect(state(id)).toBe('idle');
    expect(rig.told('host.disconnected')).toEqual([
      expect.objectContaining({ hostId: id, reason: 'unused' }),
    ]);
    await link.lost;

    const kept = known('kept', fake, { keep_connected: true });
    await rig.links.need(kept);
    t.clock.advance(DAY);
    expect(state(kept)).toBe('online');
  });

  it('L24b §5.11: a lost link comes back while somebody holds it, and at once when woken', async () => {
    const fake = await server();
    const id = known('box', fake);
    rig.links.hold(id);
    const link = await rig.links.need(id);
    fake.link.cut();
    await link.lost;
    await expect.poll(() => state(id)).toBe('backoff');
    expect(rig.told('host.disconnected')).toEqual([expect.objectContaining({ reason: 'lost' })]);
    expect(rig.links.current(id)).toBeUndefined();
    fake.link.restore();
    rig.links.nudge();
    await expect.poll(() => state(id)).toBe('online');
    expect(await echo(id)).toBe('ahoy\n');
  });

  it('L24b §4.1: callers share one attempt, and one that leaves stops nobody', async () => {
    const fake = await server();
    const id = known('box', fake);
    const abort = new AbortController();
    const calls = [rig.links.need(id, abort.signal), rig.links.need(id), rig.links.need(id)];
    abort.abort();
    const [gone, ...stay] = await Promise.allSettled(calls);
    expect(gone).toMatchObject({ status: 'rejected', reason: { code: 'rpc.cancelled' } });
    expect(new Set(stay.map((one) => one.status === 'fulfilled' && one.value)).size).toBe(1);
    expect(fake.link.total()).toBe(1);
    // A disconnect ends the attempt for everybody.
    rig.links.disconnect(id);
    const late = rig.links.need(id);
    rig.links.disconnect(id);
    await expect(late).rejects.toMatchObject({ code: 'host.offline' });
    expect(state(id)).toBe('idle');
  });

  it('L24b §5.2: a question of the server is put only to a person who connects', async () => {
    const fake = await server({
      users: { ada: { interactive: { prompts: ['Code: '], answers: ['246810'] } } },
    });
    const id = known('box', fake);
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.auth_failed' });
    const asked: [string, string[]][] = [];
    await rig.links.connect(id, (host, question) => {
      asked.push([host, question.prompts.map(({ text }) => text)]);
      return Promise.resolve(['246810']);
    });
    expect(asked).toEqual([[id, ['Code: ']]]);
    expect(state(id)).toBe('online');
  });
});
