import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import { newKeyPair, sasOf } from '@koda/noise';
import { registrationChallenge } from '../../src/core/remote';
import { createAuthenticator } from '../fixtures/m10-authenticator';
import { clientOver } from '../fixtures/m10-phone-client';
import { connected, freePort, random, type Phone } from '../fixtures/m10-remote-phone';
import { LEGS, type ContractBackend } from './transport';
import { validatingClient } from './validating-client';

/**
 * `remote.*` (L24 §3.1) on both legs. The phone of the mock comes by itself after a moment. A real
 * Core has one of this process, over its socket and the handshake, whose calls are checked as well.
 */
const SCOPES: DeviceScope[] = ['read', 'chat'];
const NO_DEVICE = 'dev_01JM0CK0000000000000000000' as const;
const NO_PAIRING = 'pai_01JM0CK0000000000000000000' as const;
type PairingId = `pai_${string}`;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`remote access on the ${leg.name} Core (L24 §3.1)`, () => {
    let backend: ContractBackend | undefined;
    const phones: Phone[] = [];
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const refuses = (work: Promise<unknown>, code: string) =>
      expect(work).rejects.toMatchObject({ code });

    beforeAll(async () => {
      backend = await leg.factory('empty');
      // The key of this computer is in the vault, and a Core without a keychain has none yet.
      const { vault } = client();
      if ((await vault.status({})).state === 'uninitialized')
        await vault.setup({ method: 'passphrase', passphrase: 'correct horse battery staple' });
    }, 60_000);
    afterAll(async () => {
      for (const { ws } of phones) ws.terminate();
      await backend?.close();
      backend = undefined;
    });

    /** The phone reads the code of the desktop and says who it is. */
    async function phoneReads(url: string, port: number) {
      const { hash, origin } = new URL(url);
      const parts = new URLSearchParams(hash.slice(1));
      const coreKey = Uint8Array.from(Buffer.from(parts.get('k') ?? '', 'base64url'));
      const at = { port, origin, key: newKeyPair(random), coreKey };
      const open = async () => {
        const phone = await connected(at);
        phones.push(phone);
        return { phone, app: validatingClient(clientOver(phone), 'real').client };
      };
      const { app, phone } = await open();
      const claim = { token: parts.get('t') ?? '', name: 'Phone', platform: 'ios' } as const;
      const { value } = await app.remote.pairing.claim(claim);
      expect(value.sas).toBe(sasOf(phone.transport.handshakeHash));
      return { app, phone, origin, open };
    }
    /** What only a phone calls. No push service is asked: the port of this one is refused before. */
    async function deviceCalls(
      { remote }: KodaClient,
      key: ReturnType<typeof createAuthenticator>,
    ) {
      const foreign = Buffer.from(random(32)).toString('base64url');
      const wrong = key.create(foreign);
      await refuses(remote.devices.registerWebauthn(wrong), 'remote.webauthn_invalid');
      const proof = { challengeId: 'a'.repeat(32), assertion: key.get(foreign) };
      await refuses(remote.verify(proof), 'remote.verification_failed');
      const p256dh = Buffer.from([4, ...random(64)]).toString('base64url');
      const auth = Buffer.from(random(16)).toString('base64url');
      const endpoint = 'https://push.example.com:8443/one';
      await refuses(remote.push.subscribe({ endpoint, p256dh, auth }), 'remote.push_invalid');
      expect((await remote.push.unsubscribe({})).value).toEqual({ ok: true });
    }
    async function until(pairingId: PairingId, wanted: string) {
      for await (const frame of await client().remote.pairing.result({ pairingId })) {
        const last = frame.type === 'items' ? frame.items.at(-1) : undefined;
        if (last?.state === wanted) return last;
      }
      throw new Error(`the pairing never became ${wanted}`);
    }

    it('L24 §4.1: is off at first, takes its settings and refuses what cannot work', async () => {
      const { remote } = client();
      expect(await remote.status({})).toMatchObject({
        ...{ enabled: false, state: 'off', reach: 'local', urls: [], connections: 0 },
      });
      expect((await remote.configure({ keepAwake: true })).value.keepAwake).toBe(true);
      await refuses(
        remote.configure({ reach: 'tunnel', publicOrigin: 'http://koda.example.com' }),
        'remote.tls_required',
      );
      expect((await remote.status({})).reach).toBe('local');
      await refuses(remote.pairing.start({ scopes: SCOPES }), 'remote.disabled');
      expect(await remote.devices.list({})).toEqual([]);
      const nobody = { id: NO_DEVICE };
      const { devices } = remote;
      await refuses(devices.update({ ...nobody, name: 'x' }), 'remote.device_not_found');
      await refuses(devices.renew(nobody), 'remote.device_not_found');
      await refuses(devices.revoke(nobody), 'remote.device_not_found');
      await refuses(devices.allowWebauthnRegistration(nobody), 'remote.device_not_found');
      await refuses(devices.clearWebauthn(nobody), 'remote.device_not_found');
      await refuses(remote.push.test({ deviceId: NO_DEVICE }), 'remote.device_not_found');
      await refuses(remote.pairing.reject({ pairingId: NO_PAIRING }), 'remote.pairing_invalid');
      const ended = await remote.endInputGrant({ terminalId: 'trm_01JM0CK0000000000000000000' });
      expect(ended.value).toEqual({ ended: 0 });
    });

    it('L24 §5.4: a phone pairs after both screens show the same digits, and is removed', async () => {
      const { remote } = client();
      const { devices, pairing } = remote;
      const port = await freePort();
      await remote.configure({ port });
      const { value: up } = await remote.enable({});
      expect(up).toMatchObject({ enabled: true, state: 'listening', port });
      expect(up.urls).toHaveLength(1);

      const first = (await pairing.start({ scopes: SCOPES })).value;
      expect((await pairing.reject({ pairingId: first.pairingId })).value).toEqual({ ok: true });
      expect((await until(first.pairingId, 'rejected')).pairingId).toBe(first.pairingId);

      const { value: code } = await pairing.start({ scopes: SCOPES });
      const { pairingId } = code;
      const yes = { pairingId, sasConfirmed: true, scopes: SCOPES, expiresInDays: 30 } as const;
      await refuses(pairing.approve(yes), 'remote.pairing_invalid');
      const own = leg.name === 'real' ? await phoneReads(code.url, port) : undefined;
      expect((await until(pairingId, 'claimed')).sas).toMatch(/^\d{6}$/);
      if (own) {
        const key = createAuthenticator(own.origin);
        const challenge = registrationChallenge(own.phone.transport.handshakeHash);
        const input = { pairingId, ...key.create(challenge) };
        expect((await own.app.remote.pairing.registerWebauthn(input)).value).toEqual({ ok: true });
      }
      const { value: device } = await pairing.approve(yes);
      expect(device).toMatchObject({ state: 'active', scopes: SCOPES, current: false });
      const { id } = device;
      expect((await devices.list({})).map((one) => one.id)).toEqual([id]);

      const renamed = await devices.update({ id, name: 'Pocket', scopes: [...SCOPES, 'approve'] });
      expect(renamed.value).toMatchObject({ name: 'Pocket', scopes: ['read', 'chat', 'approve'] });
      expect((await devices.renew({ id, days: 7 })).value.id).toBe(id);
      expect((await devices.clearWebauthn({ id })).value.webauthnRegistered).toBe(false);
      await refuses(devices.update({ id, confirmOnDevice: true }), 'remote.webauthn_missing');
      expect((await devices.allowWebauthnRegistration({ id })).value.id).toBe(id);
      expect((await remote.push.test({ deviceId: id })).value).toEqual({ delivered: false });
      if (own) await deviceCalls((await own.open()).app, createAuthenticator(own.origin));

      expect((await devices.revoke({ id })).value).toEqual({ ok: true });
      await refuses(devices.renew({ id }), 'remote.device_revoked');
      expect((await remote.disable({})).value).toMatchObject({ enabled: false, state: 'off' });
    });
  });
}
