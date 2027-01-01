import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import type { HostInput } from '@koda/contracts/entities/hosts';
import { makeSshKey, startFakeSsh } from '../fake-ssh';
import { drivenAgent } from './seed';
import { LEGS, type ContractBackend } from './transport';

/**
 * `hosts.*` and `code.cloneOnHost` (L24b §3.1) on both legs, over SSH alone. The real Core reaches a
 * fake server in this process, whose commands run in a temporary home. A Koda on the host needs its
 * bundle, so `src/core/api/compose/m10-*.test.ts` and the container tests cover what it does.
 */
type HostId = `hst_${string}`;
const NOBODY = 'hst_01JM0CK0000000000000000000' as const;
const NEVER = 'cnv_01JM0CK0000000000000000000' as const;

/** Where a host answers: an address of the mock, or the fake server on this computer. */
async function placeOf(backend: ContractBackend) {
  if (backend.home === undefined)
    return {
      to: { address: 'build.example.com', port: 22, auth: 'agent' as const },
      end: () => {},
    };
  const pair = makeSshKey();
  const server = await startFakeSsh({ users: { ada: { keys: [pair.publicKey] } } });
  const folder = join(backend.home, '.ssh');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const keyPath = join(folder, 'test_key');
  await writeFile(keyPath, pair.privateKey, { mode: 0o600 });
  await writeFile(join(folder, 'config'), `Host staging\n  HostName ${server.host}\n  User ada\n`);
  const { host: address, port } = server;
  return {
    to: { address, port, username: 'ada', auth: 'key' as const, keyPath },
    end: () => server.close(),
  };
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`hosts on the ${leg.name} Core (L24b §3.1)`, () => {
    let backend: ContractBackend | undefined;
    let place: Awaited<ReturnType<typeof placeOf>> | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const refuses = (work: Promise<unknown>, code: string) =>
      expect(work).rejects.toMatchObject({ code });
    const input = (name: string): HostInput => {
      if (!place) throw new Error('no host answers');
      return { name, ...place.to };
    };
    const reaches = (id: HostId, state: string) =>
      expect
        .poll(async () => (await client().hosts.get({ id })).linkState, { timeout: 20_000 })
        .toBe(state);
    /** As a person does it: connect, look at the key, say yes. */
    async function online(name: string): Promise<HostId> {
      const { hosts } = client();
      const { id } = (await hosts.create({ host: input(name) })).value;
      await refuses(hosts.connect({ id }), 'host.untrusted_key');
      const { shownKey } = await hosts.get({ id });
      if (!shownKey) throw new Error('no key was shown');
      await hosts.trustKey({ id, sha256: shownKey.sha256 });
      await reaches(id, 'online');
      return id;
    }

    beforeAll(async () => {
      backend = await leg.factory('team');
      place = await placeOf(backend);
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      await place?.end();
      backend = undefined;
    });

    it('L24b §3.1: lists this computer, and a host that nobody added is not found', async () => {
      const { hosts } = client();
      expect((await hosts.list({})).map(({ kind }) => kind)).toEqual(['local']);
      const id = { id: NOBODY };
      await refuses(hosts.get(id), 'host.not_found');
      await refuses(hosts.connect(id), 'host.not_found');
      await refuses(hosts.disconnect(id), 'host.not_found');
      await refuses(hosts.probe(id), 'host.not_found');
      await refuses(hosts.update({ ...id, patch: { name: 'x' } }), 'host.not_found');
      await refuses(hosts.archive(id), 'host.not_found');
      await refuses(hosts.forget(id), 'host.not_found');
      await refuses(hosts.autonomyStatus(id), 'host.not_found');
      expect((await hosts.sshConfigAliases({})).map(({ alias }) => alias)).toContain('staging');
    });

    it('L24b §3.1: a host has one name, and its form says what it lacks', async () => {
      const { hosts } = client();
      const { value } = await hosts.create({ host: input('Build') });
      expect(value).toMatchObject({
        name: 'Build',
        kind: 'ssh',
        mode: 'agentless',
        linkState: 'idle',
      });
      await refuses(hosts.create({ host: input('Build') }), 'host.name_taken');
      await refuses(
        hosts.create({ host: { ...input('Other'), defaultDir: 'code' } }),
        'host.invalid',
      );
      const renamed = await hosts.update({ id: value.id, patch: { name: 'Farm', concurrency: 3 } });
      expect(renamed.value).toMatchObject({ id: value.id, name: 'Farm', concurrency: 3 });
      expect((await hosts.list({})).map(({ name }) => name)).toContain('Farm');
      expect((await hosts.forget({ id: value.id })).value).toMatchObject({
        removed: true,
        unreachable: false,
        owed: { hostId: value.id, cleanupPending: false, uninstalls: [] },
      });
      // Only Koda leaves the host. Its entry stays, until it is archived.
      expect((await hosts.get({ id: value.id })).archivedAt).toBeUndefined();
    });

    it('L24b §4.1: tests a host, and connects it only after its key was confirmed', async () => {
      const { hosts } = client();
      const draft = (await hosts.test({ target: { draft: input('Draft') } })).value;
      expect(draft.hostKey?.known).toBe('unknown');
      expect(draft.steps.at(-1)).toMatchObject({
        id: 'hostkey',
        ok: false,
        errorCode: 'host.untrusted_key',
      });
      const { id } = (await hosts.create({ host: input('Trusted') })).value;
      await refuses(hosts.connect({ id }), 'host.untrusted_key');
      const before = await hosts.get({ id });
      expect(before).toMatchObject({
        linkState: 'awaiting_trust',
        shownKey: draft.hostKey && { alg: draft.hostKey.alg, sha256: draft.hostKey.sha256 },
        keyCheck: { verdict: 'unknown' },
      });
      const other = `SHA256:${'A'.repeat(43)}`;
      await refuses(hosts.trustKey({ id, sha256: other }), 'host.key_mismatch_unconfirmed');
      await hosts.trustKey({ id, sha256: before.shownKey?.sha256 ?? '' });
      await reaches(id, 'online');
      expect((await hosts.connect({ id })).value.linkState).toBe('online');
      const tested = (await hosts.test({ target: { id } })).value;
      expect(tested.steps.every(({ ok }) => ok)).toBe(true);
      expect(tested.steps.at(-1)?.id).toBe('probe');
      expect(tested.hostKey?.known).toBe('match');
      expect((await hosts.disconnect({ id })).value.linkState).toBe('idle');
      expect((await hosts.archive({ id })).value).toMatchObject({ ok: true, cleanup: 'done' });
      expect((await hosts.list({})).map((host) => host.id)).not.toContain(id);
      expect((await hosts.list({ includeArchived: true })).map((host) => host.id)).toContain(id);
    });

    it('L24b §3.1: says what a host is, how it does and which folders it has', async () => {
      const { hosts } = client();
      const id = await online('Machine');
      const { value: found } = await hosts.probe({ id });
      expect(found).toMatchObject({ platform: 'posix', forwards: { remoteTcp: true } });
      const samples = await hosts.metrics({ id });
      for await (const frame of samples) {
        if (frame.type !== 'items') continue;
        expect(frame.items[0]?.at).toEqual(expect.any(String));
        break;
      }
      const home = found.folders?.home ?? '';
      expect(await hosts.browse({ id, path: home })).toMatchObject({ truncated: false });
      await refuses(hosts.browse({ id, path: `${home}/no such folder` }), 'host.path_denied');
      // Nobody works there, so nothing is measured. Looking at a folder connects the host again.
      await hosts.disconnect({ id });
      const read = async () => {
        for await (const _frame of await hosts.metrics({ id })) return;
      };
      await refuses(read(), 'host.offline');
      await hosts.browse({ id, path: home });
      expect((await hosts.get({ id })).linkState).toBe('online');
    });

    it('L24b §5.9: opens a port of a host once and closes it', async () => {
      const { hosts } = client();
      const { forwards } = hosts;
      const hostId = await online('Ports');
      expect(await forwards.list({ hostId })).toEqual([]);
      const { value: open } = await forwards.open({ hostId, remotePort: 5_173 });
      expect(open).toMatchObject({ hostId, remotePort: 5_173, state: 'open' });
      expect(open.localUrl).toContain(String(open.localPort));
      expect((await forwards.open({ hostId, remotePort: 5_173 })).value.id).toBe(open.id);
      expect((await forwards.list({})).map(({ id }) => id)).toContain(open.id);
      expect((await forwards.close({ id: open.id })).value).toEqual({ ok: true });
      expect(await forwards.list({ hostId })).toEqual([]);
      await refuses(forwards.open({ hostId: NOBODY, remotePort: 5_173 }), 'host.not_found');
    });

    it('L24b §5.13, §5.33: a host over SSH alone has no Koda, so nothing runs there on its own', async () => {
      const { hosts, automations } = client();
      const id = await online('Plain');
      await refuses(hosts.installCore({ id }), 'host.mode_unavailable');
      await refuses(hosts.updateCore({ id, whenIdle: true }), 'host.mode_unavailable');
      await refuses(hosts.setAutonomy({ id, enabled: true }), 'host.autonomy_requires_core');
      expect(await hosts.autonomyStatus({ id })).toMatchObject({ enabled: false, installs: [] });
      expect(await hosts.owed({})).toEqual([]);
      expect(await hosts.owed({ id })).toMatchObject([{ hostId: id, cleanupPending: false }]);
      await refuses(hosts.abandon({ id, confirm: true }), 'host.abandon_unneeded');
      await refuses(
        hosts.resolveDeferred({ hostId: id, callId: 'never', action: 'discard' }),
        'host.deferred_not_found',
      );
      await refuses(hosts.reattachMirror({ conversationId: NEVER }), 'conversation.not_found');

      const agent = await drivenAgent(client());
      const { value: routine } = await automations.create({
        name: 'Digest',
        agentId: agent.id,
        prompt: 'Write the digest',
        trigger: {
          ...{ kind: 'schedule', label: '', cron: '0 7 * * *', tz: 'UTC' },
          ...{ missed: 'run-once', overlap: 'skip', catchUpMax: 3 },
        },
        destination: { kind: 'none', label: '' },
      });
      await refuses(
        automations.hostCopies({ id: routine.id, hostId: id }),
        'automation.host_not_autonomous',
      );
      await refuses(
        hosts.takeOverAutomation({ automationId: routine.id, ack: true }),
        'automation.not_installed',
      );
    });

    it('L24b §5.34: a runtime comes only to a host, and an unknown job has no progress', async () => {
      const { hosts } = client();
      await refuses(hosts.installRuntime({ id: NOBODY, kind: 'node' }), 'host.not_found');
      const { id } = (await hosts.create({ host: input('Runtimes') })).value;
      await refuses(hosts.installRuntime({ id, kind: 'node' }), 'host.untrusted_key');
      const read = async () => {
        for await (const _frame of await hosts.job({ jobId: 'never' })) return;
      };
      await refuses(read(), 'rpc.not_found');
      await refuses(
        hosts.confirmProxyCommand({ id, sha256: '0'.repeat(64) }),
        'host.proxy_command_unconfirmed',
      );
    });

    it('L24b §3.1: a clone names a host and a folder of it', async () => {
      const { code } = client();
      const url = 'https://example.com/team/app.git';
      await refuses(code.cloneOnHost({ hostId: NOBODY, url }), 'host.not_found');
      const id = await online('Clones');
      await refuses(code.cloneOnHost({ hostId: id, url, dir: 'code' }), 'code.path_denied');
    });
  });
}
