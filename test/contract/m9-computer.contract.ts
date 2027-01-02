import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/**
 * `computer.*` and `browser.*` (L23 §3.1) on both legs, as far as a Core without a screen and
 * without an installed browser goes. What a session does is tested in `core/computer` and, for the
 * mock, in `mock-core/computer/computer.test.ts`.
 */
const NEVER = 'cus_01JM0CK0000000000000000000' as const;
const NO_PROFILE = 'bpr_01JM0CK0000000000000000000' as const;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`computer use on the ${leg.name} Core (L23 §3.1)`, () => {
    let backend: ContractBackend | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const refuses = (work: Promise<unknown>, code: string) =>
      expect(work).rejects.toMatchObject({ code });

    beforeAll(async () => {
      backend = await leg.factory('team');
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L23 §3.1: tells what this computer can do, with use of the screen off at first', async () => {
      const status = await client().computer.status({});
      expect(status.live).toEqual([]);
      expect(status.browser).toMatchObject({ enabled: true, engine: 'playwright-chromium' });
      expect(status.desktop).toMatchObject({
        enabled: false,
        experimental: true,
        needsRelaunch: false,
        hotkeyRegistered: false,
      });
    });

    it('L23 §3.1: follows the settings of the group', async () => {
      await client().settings.set({ key: 'computer.desktop.enabled', value: true });
      expect((await client().computer.status({})).desktop.enabled).toBe(true);
      await client().settings.reset({ keys: ['computer.desktop.enabled'] });
      expect((await client().computer.status({})).desktop.enabled).toBe(false);
    });

    it('L23 §5.1, §5.4: asks the system for permissions, and installs the pinned browser alone', async () => {
      const { computer } = client();
      const { value: found } = await computer.permissions.check({});
      expect(found).toEqual((await computer.status({})).desktop.permissions);
      const { value: asked } = await computer.permissions.request({ kind: 'screen' });
      expect(asked).toEqual({ openedSettings: leg.name === 'mock', relaunchRequired: false });
      const install = computer.browser.install({});
      // The Core of a checkout has no build manifest, so it knows no archive that it may fetch.
      if (leg.name === 'real') await refuses(install, 'computer.install_failed');
      else expect((await install).value).toEqual({ ok: true });
    });

    it('L26 §5.14: lists what the system allows, and asks it through the app', async () => {
      const { permissions } = client().system;
      const { items } = await permissions.list({});
      const asked = permissions.request({ kind: 'microphone' });
      // A Core without an app beside it has nobody to ask.
      if (leg.name === 'real') {
        expect(items).toEqual([]);
        await refuses(asked, 'core.no_host');
      } else {
        expect(items.map(({ kind }) => kind)).toContain('microphone');
        expect((await asked).value).toHaveProperty('outcome');
      }
    });

    it('L23 §4.1: refuses a session that never was, and stopping without one counts zero', async () => {
      const { computer } = client();
      const id = { computerSessionId: NEVER };
      expect((await computer.sessions.list({})).items).toEqual([]);
      expect((await computer.stop({})).value).toEqual({ stopped: 0 });
      await refuses(computer.stop(id), 'computer.not_found');
      await refuses(computer.resume(id), 'computer.not_found');
      await refuses(computer.takeover.done(id), 'computer.not_found');
      await refuses(computer.sessions.frames(id), 'computer.not_found');
      const event = { kind: 'text', text: 'x' } as const;
      await refuses(
        computer.takeover.input({ ...id, inputId: 'input-0001', event }),
        'computer.not_found',
      );
      const answer = { kind: 'dialog', id: '1', accept: true, text: 'x' } as const;
      await refuses(
        computer.takeover.input({ ...id, inputId: 'input-0002', event: answer }),
        'computer.not_found',
      );
      const first = async (open: Promise<AsyncIterable<unknown>>) => {
        for await (const _frame of await open) return;
      };
      await refuses(first(computer.live(id)), 'computer.not_found');
      await refuses(first(computer.takeover.view(id)), 'computer.not_found');
    });

    it('L23 §5.2: keeps the shared profile first and refuses to rename or delete it', async () => {
      const { profiles } = client().browser;
      const [shared] = await profiles.list({});
      if (!shared) throw new Error('no shared profile');
      expect(shared).toMatchObject({ kind: 'shared', sizeBytes: 0, missing: false, inUse: false });
      expect(shared.lastUsedAt).toBeUndefined();
      await refuses(profiles.rename({ id: shared.id, name: 'Mine' }), 'browser.profile_builtin');
      await refuses(profiles.delete({ id: shared.id }), 'browser.profile_builtin');
      expect((await profiles.clearData({ id: shared.id })).value.id).toBe(shared.id);
    });

    it('L23 §5.2: creates, renames and deletes a named profile, with one name each', async () => {
      const { profiles } = client().browser;
      const { value: work } = await profiles.create({ name: '  Work  ' });
      expect(work).toMatchObject({ kind: 'named', name: 'Work' });
      await refuses(profiles.create({ name: 'WORK' }), 'browser.profile_name_taken');
      const { value: bank } = await profiles.create({ name: 'Bank' });
      await refuses(profiles.rename({ id: bank.id, name: 'work' }), 'browser.profile_name_taken');
      expect((await profiles.rename({ id: work.id, name: 'Office' })).value.name).toBe('Office');
      expect((await profiles.list({})).map(({ kind, name }) => [kind, name])).toEqual([
        ['shared', undefined],
        ['named', 'Bank'],
        ['named', 'Office'],
      ]);
      for (const { id } of [work, bank])
        expect((await profiles.delete({ id })).value).toEqual({ ok: true });
      await refuses(profiles.delete({ id: work.id }), 'browser.profile_not_found');
      await refuses(profiles.clearData({ id: NO_PROFILE }), 'browser.profile_not_found');
    });

    it('L23 §9: an agent takes a named profile in its permissions', async () => {
      const { browser, agents } = client();
      const [agent] = (await agents.list({})).items;
      if (!agent) throw new Error('no agent');
      const { value: profile } = await browser.profiles.create({ name: 'Research' });
      const { value } = await agents.update({
        id: agent.id,
        patch: { permissions: { browserProfile: profile.id } },
        rev: agent.rev,
      });
      expect(value.permissions.browserProfile).toBe(profile.id);
      await browser.profiles.delete({ id: profile.id });
    });
  });
}
