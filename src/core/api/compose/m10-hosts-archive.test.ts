import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL, type Desktop } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** A database that comes from an archive or a backup, with hosts and work for them in it. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const one = (t: Desktop, sql: string) => t.db.prepare(sql).get() as Record<string, unknown>;

/** A trusted host that has everything the user can say yes to, and an automation that runs there. */
async function filled(t: Desktop) {
  const hosts = hostsOf(t);
  const fake = await hosts.server();
  const id = await hosts.add('studio', fake);
  await hosts.trust(id, fake);
  await t.client.hosts.update({ id, patch: { keepConnected: true } });
  await hosts.reaches(id, 'online');
  const { agent, conversationId } = await t.chat('Rune');
  const { value: automation } = await t.client.automations.create({
    name: 'Rounds',
    agentId: agent.id,
    prompt: 'Look around',
    destination: { kind: 'none', label: '' },
    trigger: { kind: 'schedule', cron: '0 * * * *', tz: 'UTC' },
  });
  t.db.exec(`
    update hosts set agent_forwarding = 1, transport = 'system-ssh', mode = 'remote-core',
      autonomy = 'on', autonomy_ack_version = 1 where id = '${id}';
    update automations set runs_on_host = 1 where id = '${automation.id}';
    insert into host_installs (install_id, automation_id, host_id, rev_wanted, resume_after,
      updated_at) values ('01J00000000000000000000009', '${automation.id}', '${id}', 1, 0, 0);
    insert into sessions (id, conversation_id, opened_reason, seed, sync_state, host_id, created_at)
      values ('ses_01J00000000000000000000001', '${conversationId}', 'new', 'empty', 'live', '${id}', 0);
    insert into integration_accounts (id, integration_id, external_id, name, handle, auth_method,
      allow_on_hosts, connected_at)
      values ('acc_01J00000000000000000000001', 'github', 'one', 'User', 'test', 'token', 1, 0);
    insert into integration_host_grants (id, account_id, integration_id, account_label, host_id,
      kind, vault_ref, revocation, status, created_at, updated_at)
      values ('ihg_1', 'acc_01J00000000000000000000001', 'github', 'test', '${id}', 'copy',
        'secret://sec_1', 'none', 'active', 0, 0);
    insert into event_subscriptions (id, source, account_id, resource, token, scheme, registration,
      reachability, state, created_at)
      values ('evs_01J00000000000000000000001', 'github', 'acc_01J00000000000000000000001', 'repo:a', '${'t'.repeat(43)}',
        'github', 'manual', 'tunnel', 'verified', 0);
    insert into event_polls (source, account_id, resource, cursor, watermark, interval_s,
      next_poll_at) values ('github', 'acc_01J00000000000000000000001', 'repo:a', 'c1', 'w1', 60,
        9999999999999);
    insert or replace into sync_jobs (id, kind, target_id, next_due_at)
      values ('sync_1', 'integration-events', 'gone', 9999999999999);
  `);
  return { hosts, fake, id, automationId: automation.id };
}

/** The other mode and the transport of the system are packages of their own, so neither dials here. */
const dialable = (t: Desktop) =>
  t.db.exec("update hosts set mode = 'agentless', autonomy = 'off', transport = 'ssh2'");

const ofHost = (id: string) =>
  `select transport, agent_forwarding, autonomy, namespace, host_key_sha256,
     host_key_confirmed_at is not null as trusted from hosts where id = '${id}'`;
const MIRROR = `select sync_state from sessions where id = 'ses_01J00000000000000000000001'`;
const count = (t: Desktop, table: string) =>
  t.db.prepare(`select count(*) from ${table}`).pluck().get();

it(
  'L02 AC 31, L24b AC 96: an imported host is dialled by nobody until the user connects it',
  { timeout: 60_000 },
  async () => {
    const t = await desktop();
    const { hosts, fake, id, automationId } = await filled(t);
    const before = one(t, ofHost(id));
    const { storage } = t.client;
    const path = join(t.home, 'move.zip');
    t.dialogs.save = path;
    t.dialogs.confirmed = true;
    const out = await storage.export({ destination: { pick: true }, includeWorkspaceFiles: false });
    await t.waitForJob(out.value.jobId);
    const { value } = await storage.inspectImport({ archive: await t.grant(path) });
    const staged = await storage.import({ archiveId: value.archiveId, confirm: 'replace' });
    await t.waitForJob(staged.value.jobId);
    const dialled = fake.link.total();
    const asked = fake.log.auth.length;
    await t.restart('restore', { locked: true });
    await t.client.vault.setup({ method: 'passphrase', passphrase: 'another long passphrase' });

    expect(one(t, ofHost(id))).toEqual({
      transport: 'ssh2',
      agent_forwarding: 0,
      autonomy: 'off',
      namespace: expect.not.stringMatching(String(before['namespace'])) as string,
      host_key_sha256: fake.hostKey.fingerprint,
      trusted: 0,
    });
    expect(one(t, MIRROR)).toEqual({ sync_state: 'detached' });
    expect(one(t, `select runs_on_host from automations where id = '${automationId}'`)).toEqual({
      runs_on_host: 0,
    });
    expect(one(t, 'select allow_on_hosts from integration_accounts')).toEqual({
      allow_on_hosts: 0,
    });
    for (const table of ['host_installs', 'event_subscriptions', 'integration_host_grants'])
      expect(count(t, table)).toBe(0);
    expect((await t.client.storage.lastImportReport({}))?.disabled).toContainEqual(
      expect.objectContaining({ kind: 'hosts', id, labelKey: 'storage.import.host_untrusted' }),
    );

    dialable(t);
    // It was kept connected, and it is asked for once more. Nobody goes there by himself.
    await expect(t.client.hosts.probe({ id })).rejects.toMatchObject({
      code: 'host.secret_missing',
    });
    expect(await hosts.state(id)).toBe('needs_user');
    t.clock.advance(60 * 60_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.link.total()).toBe(dialled);

    await t.client.hosts.connect({ id }).catch(() => undefined);
    await hosts.reaches(id, 'awaiting_trust');
    expect(fake.link.total()).toBeGreaterThan(dialled);
    expect(fake.log.auth).toHaveLength(asked);
    await t.client.hosts.trustKey({ id, sha256: fake.hostKey.fingerprint });
    await hosts.reaches(id, 'online');
    expect(fake.log.auth.length).toBeGreaterThan(asked);
  },
);

it(
  'L02 AC 31: a backup keeps the host, its automation and its trust, and connects again',
  { timeout: 60_000 },
  async () => {
    const t = await desktop();
    const { hosts, fake, id, automationId } = await filled(t);
    const before = one(t, ofHost(id));
    const { storage } = t.client;
    const { value } = await storage.backup({});
    await t.waitForJob(value.jobId);
    const manual = (await storage.listBackups({})).items.find(({ kind }) => kind === 'manual');
    if (!manual) throw new Error('no backup');
    await t.client.hosts.disconnect({ id });
    t.db.exec(`update hosts set host_key_confirmed_at = null, transport = 'ssh2'`);
    t.dialogs.confirmed = true;
    await storage.restore({ backupId: manual.id, confirm: 'restore' });
    await t.restart(true);

    expect(one(t, ofHost(id))).toEqual({ ...before, trusted: 1 });
    expect(one(t, `select runs_on_host from automations where id = '${automationId}'`)).toEqual({
      runs_on_host: 1,
    });
    expect(count(t, 'host_installs')).toBe(1);
    // Pending after the restore (`seal-triggers.test.ts`). The account has no sign-in, so it fails.
    expect(one(t, 'select state from event_subscriptions')).toEqual({ state: 'failing' });
    expect(count(t, 'event_polls where cursor is not null or watermark is not null')).toBe(0);
    expect(count(t, "sync_jobs where id = 'sync_1'")).toBe(0);
    dialable(t);
    await t.client.hosts.connect({ id });
    await expect.poll(() => hosts.state(id), POLL).toBe('online');
    expect(fake.log.auth.at(-1)).toMatchObject({ accepted: true });
  },
);
