import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostDetailViewSchema, HostViewSchema } from '@koda/contracts/entities/hosts';
import type { SecureFormField } from '@koda/contracts/entities/vault';
import {
  makeSshKey,
  startFakeSsh,
  type FakeSsh,
  type FakeSshOptions,
} from '../../../../test/fake-ssh';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { RegistryDeps } from './deps';
import { hostRig, type HostRig } from './testing';

const ME = { principal: 'local-desktop', clientId: 'window-1' } as const;
const OTHER = { ...ME, clientId: 'window-2' };
let t: MigratedTestDb;
let rig: HostRig;
let hosts: Awaited<ReturnType<HostRig['registry']>>;
const closers: (() => Promise<void> | void)[] = [];
beforeEach(() => {
  t = migratedTestDb();
  rig = hostRig(t);
});
afterEach(async () => {
  hosts.stop();
  hosts.secrets.close();
  for (const close of closers.splice(0)) await close();
  t.close();
});

async function server(options: Partial<FakeSshOptions> = {}): Promise<FakeSsh> {
  const fake = await startFakeSsh({ users: rig.users, ...options });
  closers.push(() => fake.close());
  return fake;
}
const open = async (more?: Partial<RegistryDeps>) => (hosts = await rig.registry(more));
const at = ({ host, port }: FakeSsh) => ({ address: host, port, username: 'ada' });
const withKey = (fake: FakeSsh, name = 'box') =>
  ({ name, ...at(fake), auth: 'key', keyPath: rig.keyPath }) as const;
const create = async (host: Parameters<typeof hosts.service.create>[0]['host']) =>
  (await hosts.service.create({ host }, ME)).value;
const get = async (id: string, who = ME as typeof ME | typeof OTHER) =>
  HostDetailViewSchema.parse(await hosts.service.get({ id }, who));
/** Fills a form as the window does, and gives its number. */
async function form(values: Record<string, string>, id?: string): Promise<string> {
  const fields = Object.keys(values).map((name): SecureFormField => ({
    name,
    label: name,
    kind: 'secret',
    required: true,
    secretKind: 'generic',
  }));
  const target = { kind: 'host' as const, ...(id ? { id } : {}) };
  const purposeKey = 'secure_form.purpose.host_question';
  const { api } = hosts.secrets;
  const made = await api.createForm({ purposeKey, fields, target }, ME.principal, ME.clientId);
  const { requestId } = made.value;
  await api.submitForm({ requestId, values }, ME.principal, ME.clientId);
  return requestId;
}
const secrets = () =>
  t.db.conn.prepare("select count(*) from secrets where owner_kind = 'host'").pluck().get();
const tables = () =>
  JSON.stringify(
    ['hosts', 'secrets', 'events', 'host_forwards'].map((table) =>
      t.db.conn.prepare(`select * from ${table}`).all(),
    ),
  );

describe('hosts.test', () => {
  it('L24b AC 1: a key that nobody confirmed is a step, and nothing is stored', async () => {
    const fake = await server();
    await open();
    const { id } = await create(withKey(fake));
    const before = tables();
    const { value } = await hosts.service.test({ target: { id } }, ME);
    expect(value.steps.map((step) => [step.id, step.ok])).toEqual([
      ['resolve', true],
      ['tcp', true],
      ['hostkey', false],
    ]);
    expect(value.steps.at(-1)).toMatchObject({ errorCode: 'host.untrusted_key' });
    expect(value.hostKey).toEqual({
      alg: 'ssh-ed25519',
      sha256: fake.hostKey.fingerprint,
      known: 'unknown',
    });
    // A host that is not saved yet answers the same.
    const draft = await hosts.service.test({ target: { draft: withKey(fake, 'draft') } }, ME);
    expect(draft.value.hostKey).toEqual(value.hostKey);
    expect(tables()).toBe(before);
    expect(fake.log.auth).toEqual([]);
    expect(rig.links.status(id).state).toBe('idle');
  });

  it('L24b AC 97: another key than the confirmed one shows as such, and one saves only a key that it saw', async () => {
    const fake = await server();
    await open();
    const { id } = await create(withKey(fake));
    rig.trust(id, { hostKey: makeSshKey() });
    const { value } = await hosts.service.test({ target: { id } }, ME);
    expect(value.hostKey).toMatchObject({ known: 'mismatch', sha256: fake.hostKey.fingerprint });
    expect(value.steps.at(-1)).toMatchObject({ id: 'hostkey', errorCode: 'host.key_mismatch' });

    const another = makeSshKey().fingerprint;
    const trust = (sha256: string) =>
      Promise.resolve().then(() => hosts.service.trustKey({ id, sha256 }, ME));
    await expect(trust(another)).rejects.toMatchObject({ code: 'host.key_mismatch_unconfirmed' });
    expect(rig.rows.get(id).host_key_sha256).not.toBe(another);
    expect((await get(id)).shownKey?.sha256).toBe(fake.hostKey.fingerprint);

    const { value: trusted } = await trust(fake.hostKey.fingerprint);
    expect(trusted.hostKey).toMatchObject({ sha256: fake.hostKey.fingerprint });
    expect(rig.told('host.key_trusted')).toEqual([{ type: 'host.key_trusted', hostId: id }]);
    // Nobody asked for the link, so a yes opens none.
    expect(trusted.linkState).toBe('idle');
    await rig.links.need(id);
  });

  it('R5561: says what is wrong with the key, and shows a file only at this computer', async () => {
    const fake = await server();
    const name = `[${fake.host}]:${fake.port}`;
    const [old, imported] = [makeSshKey(), makeSshKey()];
    const [alg, sha256] = ['ssh-ed25519', fake.hostKey.fingerprint];
    await open();
    const { id } = await create(withKey(fake));
    const look = async () => {
      await hosts.service.test({ target: { id } }, ME);
      return (await get(id)).keyCheck;
    };
    expect(await look()).toEqual({ verdict: 'unknown' });

    rig.file('known_hosts', `# mine\n${name} ${old.publicKey}\n`);
    const known = { alg, sha256: old.fingerprint, from: 'known_hosts' };
    const file = join('~', '.ssh', 'known_hosts');
    expect(await look()).toEqual({ verdict: 'changed', against: { ...known, file, line: 2 } });
    const phone = { principal: 'device:dev_1', clientId: 'phone' } as const;
    const far = await hosts.service.get({ id }, phone);
    expect(far.keyCheck).toEqual({ verdict: 'changed', against: known });

    // A key that a file forbids is not for a yes, until its line is gone.
    rig.file('known_hosts', `@revoked ${name} ${fake.hostKey.publicKey}\n`);
    const revoked = { alg, sha256, from: 'known_hosts', file, line: 1 };
    expect(await look()).toEqual({ verdict: 'revoked', against: revoked });
    const yes = () => hosts.service.trustKey({ id, sha256 }, ME);
    await expect(yes()).rejects.toMatchObject({ code: 'host.key_mismatch' });
    expect(rig.rows.get(id).host_key_sha256).toBeNull();
    rig.file('known_hosts', '');
    expect(await look()).toEqual({ verdict: 'unknown' });
    expect((await yes()).value.keyCheck).toEqual({
      verdict: 'match',
      against: { alg, sha256, from: 'koda' },
    });

    rig.trust(id, { hostKey: imported });
    t.db.write((tx) => rig.rows.update(tx, id, { host_key_confirmed_at: null }));
    expect(await look()).toEqual({
      verdict: 'unknown',
      against: { alg, sha256: imported.fingerprint, from: 'import' },
    });
  });

  it('R5563: names the hosts on the way, from this computer on', async () => {
    const [first, second, last] = [await server(), await server(), await server()];
    await open();
    const a = await create(withKey(first, 'a'));
    const b = await create({ ...withKey(second, 'b'), jumpHostId: a.id });
    const c = await create({ ...withKey(last, 'c'), jumpHostId: b.id });
    expect((await get(a.id)).jumpHostIds).toBeUndefined();
    expect((await get(c.id)).jumpHostIds).toEqual([a.id, b.id]);
  });

  it.skipIf(process.platform === 'win32')(
    'goes through every step, reports what the host can do and leaves no link behind',
    async () => {
      const [jump, fake] = [await server(), await server()];
      await open();
      const front = await create(withKey(jump, 'front'));
      rig.trust(front.id, jump);
      const { id } = await create({ ...withKey(fake), jumpHostId: front.id });
      rig.trust(id, fake);
      const { value } = await hosts.service.test({ target: { id } }, ME);
      expect(value.steps.map((step) => step.id)).toEqual([
        // The name is read by the host in front.
        'jump',
        'hostkey',
        'auth',
        'platform',
        'shell',
        'probe',
      ]);
      expect(value.steps.every((step) => step.ok)).toBe(true);
      expect(value.hostKey?.known).toBe('match');
      expect(rig.links.status(id).state).toBe('idle');
      expect(rig.rows.get(id).probed_at).toBeNull();
      await expect.poll(() => fake.link.open()).toBe(0);
    },
  );

  it('names the host in front whose key is the problem', async () => {
    const [jump, fake] = [await server(), await server()];
    await open();
    const front = await create(withKey(jump, 'front'));
    const { id } = await create({ ...withKey(fake), jumpHostId: front.id });
    const { value } = await hosts.service.test({ target: { id } }, ME);
    expect(value.steps.at(-1)).toMatchObject({ id: 'jump', errorCode: 'host.untrusted_key' });
    expect(value.hostKey).toEqual({
      alg: 'ssh-ed25519',
      sha256: jump.hostKey.fingerprint,
      known: 'unknown',
      via: front.id,
    });
  });

  it.skipIf(process.platform === 'win32')(
    'tries the password of a form that no host has yet, and keeps none',
    async () => {
      const fake = await server({ users: { ada: { password: 'sesame-43' } } });
      rig.file('known_hosts', `[${fake.host}]:${fake.port} ${fake.hostKey.publicKey}\n`);
      await open();
      const draft = { name: 'draft', ...at(fake), auth: 'password' } as const;
      const secretFormId = await form({ password: 'sesame-43' });
      const { value } = await hosts.service.test(
        { target: { draft: { ...draft, secretFormId } } },
        ME,
      );
      expect(value.steps.every((step) => step.ok)).toBe(true);
      const wrong = await form({ password: 'sesame-42' });
      const again = await hosts.service.test(
        { target: { draft: { ...draft, secretFormId: wrong } } },
        ME,
      );
      expect(again.value.steps.at(-1)).toMatchObject({ id: 'auth', errorCode: 'host.auth_failed' });
      expect(secrets()).toBe(0);
    },
  );
});

describe('the registry of hosts', () => {
  it('takes a new secret of the environment from the form, and replaces only that one', async () => {
    const fake = await server();
    await open();
    const stored = () => {
      const [row] = rig.rows.all();
      return Object.fromEntries(
        (row?.env ?? []).map((one) => [
          one.key,
          'value' in one ? one.value : hosts.secrets.store.resolve(one.secretRef as `secret://`),
        ]),
      );
    };
    const both = [
      { key: 'A', secret: true },
      { key: 'B', secret: true },
    ] as const;
    const { id } = await create({
      ...withKey(fake),
      secretFormId: await form({ env_A: 'first-value-1', env_B: 'other-value-1' }),
      env: [...both],
    });
    expect(stored()).toEqual({ A: 'first-value-1', B: 'other-value-1' });
    const secretFormId = await form({ env_B: 'other-value-2' }, id);
    await hosts.service.update({ id, patch: { secretFormId, env: [...both] } }, ME);
    expect(stored()).toEqual({ A: 'first-value-1', B: 'other-value-2' });
    expect(secrets()).toBe(2);
    // A name without a value anywhere.
    await expect(
      hosts.service.update({ id, patch: { env: [{ key: 'C', secret: true }] } }, ME),
    ).rejects.toMatchObject({ code: 'host.invalid' });
  });

  it('stores a host with its secrets and shows none of them', async () => {
    const fake = await server();
    await open();
    const secretFormId = await form({ password: 'sesame-43', TOKEN: 'token-value-99' });
    const env = [
      { key: 'REGION', value: 'eu' },
      { key: 'TOKEN', secretRef: 'secret://sec_00000000000000000000000000' },
    ];
    const host = { name: 'box', ...at(fake), auth: 'password', secretFormId } as const;
    // A window cannot give a host a secret that is not its own.
    await expect(create({ ...host, env })).rejects.toMatchObject({ code: 'host.invalid' });
    expect(rig.rows.all()).toEqual([]);

    const view = await create(host);
    expect(view).toMatchObject({ secretStored: true, auth: 'password', env: [], port: fake.port });
    expect(JSON.stringify(view)).not.toMatch(/secret:|sesame|token-value/);
    // The other field of the form was for nothing.
    expect(secrets()).toBe(1);
    expect(rig.told('host.created')).toEqual([{ type: 'host.created', hostId: view.id }]);

    // A login that is not used any more takes its password with it.
    const { value } = await hosts.service.update(
      { id: view.id, patch: { auth: 'key', keyPath: '~/.ssh/test_key' } },
      ME,
    );
    expect(value).toMatchObject({ auth: 'key', keyPath: rig.keyPath, secretStored: false });
    expect(secrets()).toBe(0);
  });

  it('refuses a name that another host has, a circle of jumps and a mode that is not there', async () => {
    const fake = await server();
    await open();
    const one = await create(withKey(fake, 'one'));
    await expect(create(withKey(fake, 'ONE'))).rejects.toMatchObject({ code: 'host.name_taken' });
    const two = await create({ ...withKey(fake, 'two'), jumpHostId: one.id });
    const patch = (id: string, more: Parameters<typeof hosts.service.update>[0]['patch']) =>
      hosts.service.update({ id, patch: more }, ME);
    await expect(patch(one.id, { jumpHostId: two.id })).rejects.toMatchObject({
      code: 'host.jump_cycle',
    });
    await expect(patch(one.id, { jumpHostId: one.id })).rejects.toMatchObject({
      code: 'host.jump_cycle',
    });
    await expect(patch(one.id, { mode: 'remote-core' })).rejects.toMatchObject({
      code: 'host.mode_unavailable',
    });
    // This computer has no ssh that can share a connection.
    await expect(patch(one.id, { transport: 'system-ssh' })).rejects.toMatchObject({
      code: 'host.mode_unavailable',
    });
    await expect(patch(one.id, { keyPath: 'relative/key' })).rejects.toMatchObject({
      code: 'host.invalid',
    });
    expect(rig.told('host.updated')).toEqual([]);
  });

  it('lets a run go on: what leads to the host changes only when none works there', async () => {
    const fake = await server();
    let runs = 0;
    await open({ work: { of: () => ({ runs, own: runs, worktrees: 0 }) } });
    const { id } = await create(withKey(fake));
    rig.trust(id, fake);
    await rig.links.need(id);
    runs = 1;
    const update = (patch: object, more = {}) => hosts.service.update({ id, patch, ...more }, ME);
    await expect(update({ port: 2_222 })).rejects.toMatchObject({ code: 'host.busy' });
    await expect(update({}, { resetNamespace: true })).rejects.toMatchObject({ code: 'host.busy' });
    // The same address is no change, and a name leads nowhere.
    const { value } = await update({ name: 'renamed', port: fake.port });
    expect(value).toMatchObject({ name: 'renamed', linkState: 'online' });
    expect(rig.told('host.updated')).toMatchObject([{ changed: ['name'] }]);
    runs = 0;
    const before = rig.rows.get(id).namespace;
    await update({}, { resetNamespace: true });
    expect(rig.rows.get(id).namespace).not.toBe(before);
    expect(rig.links.status(id).state).toBe('idle');
  });

  it('lists this computer first, and hidden and archived hosts only when asked', async () => {
    const fake = await server();
    await open();
    hosts.start({ dial: true });
    const { id } = await create(withKey(fake, 'zeta'));
    const gone = await create(withKey(fake, 'alpha'));
    rig.add('jump', { ...at(fake), hidden: true });
    await hosts.service.archive({ id: gone.id }, ME);
    const names = async (input: Parameters<typeof hosts.service.list>[0]) =>
      (await hosts.service.list(input, ME)).map((one) => HostViewSchema.parse(one).name);
    expect(await names({})).toEqual(['desk', 'zeta']);
    expect(await names({ includeArchived: true, includeHidden: true })).toEqual([
      'desk',
      'alpha',
      'jump',
      'zeta',
    ]);
    expect(hosts.counts()).toEqual({ online: 1, total: 2 });
    rig.trust(id, fake);
    await rig.links.need(id);
    expect(hosts.counts()).toEqual({ online: 2, total: 2 });
  });

  it('L24b AC 97: shows the names of the ssh configuration with what Koda does not follow', async () => {
    rig.file(
      'config',
      'Host web\n HostName 192.0.2.7\n User deploy\n Port 2200\n BindAddress 192.0.2.1\nHost *.lab\n User x\nHost inner\n ProxyCommand nc %n %p\n',
    );
    await open();
    const found = await hosts.service.sshConfigAliases({}, ME);
    expect(found.map((one) => one.alias)).toEqual(['web', 'inner']);
    expect(found[0]).toMatchObject({ hostName: '192.0.2.7', user: 'deploy', port: 2_200 });
    expect(found[0]?.unsupported).toEqual(['BindAddress']);
    expect(found[1]?.unsupported).toEqual(['ProxyCommand']);
    expect(rig.spawned).toEqual([]);
  });

  it('runs the command of a file only after a yes to its text', async () => {
    rig.file('config', 'Host inner\n HostName 192.0.2.7\n ProxyCommand nc %h %p\n');
    await open();
    const view = await create({ name: 'inner', sshConfigAlias: 'inner', auth: 'agent' });
    expect(view.proxyCommand).toMatchObject({ command: 'nc 192.0.2.7 22', confirmed: false });
    const say = (sha256: string) => hosts.service.confirmProxyCommand({ id: view.id, sha256 }, ME);
    await expect(say('a'.repeat(64))).rejects.toMatchObject({
      code: 'host.proxy_command_unconfirmed',
    });
    const { value } = await say(view.proxyCommand?.sha256 ?? '');
    expect(value.proxyCommand).toMatchObject({ confirmed: true });
    expect(rig.spawned).toEqual([]);
  });
});

describe('a server that asks', () => {
  it('asks only the window that connects, and forgets the answer', async () => {
    const interactive = { prompts: ['Verification code: '], answers: ['314159'] };
    const fake = await server({ users: { ada: { interactive } } });
    await open();
    const { id } = await create(withKey(fake));
    rig.trust(id, fake);
    const connected = hosts.service.connect({ id }, ME);
    await expect
      .poll(async () => (await get(id)).prompt?.fields)
      .toEqual([{ name: 'answer1', label: 'Verification code: ', echo: false }]);
    expect((await get(id, OTHER)).prompt).toBeUndefined();
    const requestId = (await get(id)).prompt?.formId ?? '';
    const values = { answer1: '314159' };
    await hosts.secrets.api.submitForm({ requestId, values }, ME.principal, ME.clientId);
    expect((await connected).value).toMatchObject({ linkState: 'online' });
    expect((await get(id)).prompt).toBeUndefined();
    expect(tables()).not.toContain('314159');
  });
});

describe('a host that goes', () => {
  it('is cleaned when it answers, and again when it did not', async () => {
    const fake = await server();
    let reachable = true;
    const cleaned: string[] = [];
    await open({
      remove: (link) => {
        if (!reachable) return Promise.reject(new Error('no'));
        cleaned.push(link.namespace);
        return Promise.resolve();
      },
    });
    const { id } = await create(withKey(fake));
    // Nobody ever came past its login, so nothing of Koda can be there.
    const { value: never } = await hosts.service.forget({ id }, ME);
    expect(never).toMatchObject({ removed: true, unreachable: false });
    rig.trust(id, fake);
    await rig.links.need(id);
    const { namespace } = rig.rows.get(id);
    expect((await hosts.service.forget({ id }, ME)).value.removed).toBe(true);
    expect(cleaned).toEqual([namespace]);

    reachable = false;
    const { value: owed } = await hosts.service.archive({ id }, ME);
    expect(owed).toMatchObject({ cleanup: 'pending', owed: { cleanupPending: true } });
    expect(rig.rows.get(id)).toMatchObject({ cleanup_pending: true });
    // A person can still connect it, and that finishes the work.
    reachable = true;
    rig.links.disconnect(id);
    await hosts.service.connect({ id }, ME);
    await expect.poll(() => rig.rows.get(id).cleanup_pending).toBe(false);
    expect(cleaned).toHaveLength(2);
    await expect.poll(() => fake.link.open()).toBe(0);
    expect(rig.told('host.archived')).toMatchObject([{ cleanup: 'pending' }]);
    await expect(hosts.service.connect({ id }, ME)).rejects.toMatchObject({
      code: 'host.not_found',
    });
  });

  it('L24b §5.23: goes on when what the host still tells takes longer than a person waits', async () => {
    const fake = await server();
    let tell = () => {};
    const told: string[] = [];
    let times = 0;
    await open({
      leaving: () => void told.push('leaving'),
      left: (_tx, _id, reason) => void told.push(reason),
      remove() {
        times += 1;
        return new Promise((resolve) => {
          tell = resolve;
        });
      },
    });
    const { id } = await create(withKey(fake));
    rig.trust(id, fake);
    await rig.links.need(id);
    const archived = hosts.service.archive({ id }, ME);
    await expect.poll(() => times).toBe(1);
    expect(told).toEqual(['leaving']);
    t.clock.advance(30_000);
    expect((await archived).value).toMatchObject({ cleanup: 'pending' });
    // What it still has is to come, so the copies of its sessions are not cut yet.
    expect(told).toEqual(['leaving']);
    tell();
    await expect.poll(() => rig.rows.get(id).cleanup_pending).toBe(false);
    expect(told).toEqual(['leaving', 'host_removed']);
    expect(times).toBe(1);
    // Nobody needs the connection any more.
    await expect.poll(() => fake.link.open()).toBe(0);
  });

  it('is not archived under a run, a worktree or a host behind it', async () => {
    const fake = await server();
    let work = { runs: 0, own: 0, worktrees: 2 };
    await open({ work: { of: () => work } });
    const { id } = await create(withKey(fake));
    const archive = () => hosts.service.archive({ id }, ME);
    await expect(archive()).rejects.toMatchObject({
      code: 'host.in_use',
      messageRef: { params: { runs: 0, worktrees: 2 } },
    });
    work = { runs: 0, own: 1, worktrees: 0 };
    const behind = await create({ ...withKey(fake, 'behind'), jumpHostId: id });
    await expect(archive()).rejects.toMatchObject({ code: 'host.in_use' });
    await hosts.service.archive({ id: behind.id }, ME);
    expect((await archive()).value).toMatchObject({ cleanup: 'done' });
  });
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('what a host can do', () => {
  it.skipIf(process.platform === 'win32')(
    'is asked at the first connect, when a person asks, and once a day',
    async () => {
      const fake = await server();
      await open();
      const { id } = await create(withKey(fake));
      rig.trust(id, fake);
      const detected: unknown[] = [];
      rig.domainBus.on('host.platform_detected', (event) => detected.push(event));
      rig.links.hold(id);
      const { value } = await hosts.service.probe({ id }, ME);
      expect(value).toMatchObject({ platform: 'posix', os: expect.any(String) });
      expect(detected).toEqual([{ hostId: id, platform: 'posix', driver: 'posix' }]);
      const first = rig.rows.get(id).probed_at;
      t.clock.advance(24 * 3_600_000);
      await expect.poll(() => rig.rows.get(id).probed_at).toBe((first ?? 0) + 24 * 3_600_000);
      expect(detected).toHaveLength(1);
    },
  );

  const facts: Awaited<ReturnType<RegistryDeps['probe']>> = {
    ...{ platform: 'posix', os: 'Linux 6.1', arch: 'x86_64', shell: '/bin/sh' },
    ...{ tmux: false, rg: false, docker: false, watch: 'native', agentClis: [], forgeClis: [] },
    folders: { home: '/home/ada' },
    sandbox: { mechanism: null, relay: false },
    forwards: { remoteTcp: true, streamLocal: true },
    display: { kind: null, permissions: null },
    ...{ cpus: null, memTotalBytes: null, probedAt: '2026-01-01T00:00:00.000Z' },
  };

  it('R5348: is unknown after an edit of the place, also for the hosts behind it', async () => {
    const fake = await server();
    await open({ modes: ['agentless', 'remote-core'] });
    const jump = await create(withKey(fake));
    const behind = await create({ ...withKey(fake, 'behind'), jumpHostId: jump.id });
    const all = [jump.id, behind.id];
    const known = () =>
      all.map((id) => {
        const { capabilities, probed_at } = rig.rows.get(id);
        return [capabilities !== null, probed_at];
      });
    const learn = () =>
      t.db.write((tx) => {
        for (const id of all) rig.rows.update(tx, id, { capabilities: facts, probed_at: 5 });
      });
    const edit = (id: string, patch: object) => hosts.service.update({ id, patch } as never, ME);
    const [yes, no] = [
      [true, 5],
      [false, null],
    ];

    learn();
    for (const patch of [{ name: 'other' }, { mode: 'remote-core' }, { concurrency: 3 }])
      await edit(jump.id, patch);
    expect(known()).toEqual([yes, yes]);
    for (const patch of [{ port: 2_222 }, { username: 'bob' }, { address: '127.0.0.2' }]) {
      learn();
      await edit(jump.id, patch);
      expect(known()).toEqual([no, no]);
      expect((await hosts.service.get({ id: jump.id }, ME)).capabilities).toBeUndefined();
    }
    learn();
    await edit(behind.id, { jumpHostId: null });
    expect(known()).toEqual([yes, no]);
  });

  it('R5348: takes nothing from a probe of the place before', async () => {
    const fake = await server();
    const asked = deferred<void>();
    const said = deferred<typeof facts>();
    await open({
      probe() {
        asked.resolve();
        return said.promise;
      },
    });
    const { id } = await create(withKey(fake));
    rig.trust(id, fake);
    const late = expect(hosts.service.probe({ id }, ME)).rejects.toMatchObject({
      code: 'host.offline',
    });
    await asked.promise;
    await hosts.service.update({ id, patch: { username: 'bob' } } as never, ME);
    said.resolve(facts);
    await late;
    expect(rig.rows.get(id)).toMatchObject({ capabilities: null, probed_at: null });
  });

  it('R5350: is asked once a day while the host does not say it', async () => {
    const fake = await server();
    let times = 0;
    await open({
      probe() {
        times += 1;
        return Promise.reject(new KodaError('host.unreachable'));
      },
    });
    const { id } = await create(withKey(fake));
    rig.trust(id, fake);
    rig.links.hold(id);
    await rig.links.need(id);
    for (let round = 0; round < 5; round += 1) {
      t.clock.advance(1_000);
      await new Promise(setImmediate);
    }
    expect(times).toBe(1);
    t.clock.advance(24 * 3_600_000);
    expect(times).toBe(2);
  });
});
