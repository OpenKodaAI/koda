import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { FLAGS, createAuthenticator, type Lie } from '../../../../test/fixtures/m10-authenticator';
import { registrationChallenge } from '../../remote';
import { desktopFixture, type Desktop } from './m4-fixture';
import { POLL, remoteOf } from './m10-remote-fixture';
import {
  EVERY,
  answer,
  asked,
  challengeIn,
  pass,
  refusal,
  trusted,
  waiting,
} from './m10-trust-fixture';

/** Phones that confirm by themselves (L24 §5.9): the finger of the person, with real signatures. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function open() {
  const t = await desktop();
  return { t, remote: await remoteOf(t) };
}
const settled = (work: Promise<unknown>) =>
  work.then(
    () => 'served',
    (error: unknown) => (error as { code: string }).code,
  );
const MINUTE = 60_000;
const PATH = 'workflow.removeLabel';

let count = 0;
/** A call of the phone that waits, and what it is about. */
async function parked(t: Desktop, phone: Awaited<ReturnType<typeof trusted>>) {
  const name = `label-${(count++).toString()}`;
  const { value } = await t.client.workflow.addLabel({ name, hue: 10 });
  const id = value.labels.find((one) => one.name === name)?.id;
  if (!id) throw new Error('no label');
  const call = settled(phone.client.workflow.removeLabel({ id }));
  const one = await asked(t, PATH);
  const there = async () => (await t.client.workflow.get({})).labels.some((each) => each.id === id);
  return { call, one, there };
}

it('L24 AC 14: the finger of the person at the phone lets its own call run', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const { call, one, there } = await parked(t, phone);
  const other = await remote.device(EVERY);
  // Nobody else sees the question to sign: not another device, not the desktop.
  for (const who of [other.client, t.client])
    expect(await who.approvals.get({ approvalId: one.id })).not.toHaveProperty('deviceChallenge');
  const listed = await phone.client.approvals.list({ state: 'pending' });
  expect(listed.items[0]?.deviceChallenge).toEqual(await phone.challengeOf(one.id));
  // A proof is what counts, not the wish.
  expect(await settled(phone.answer(one.id))).toBe('approval.forbidden_principal');
  expect(await there()).toBe(true);

  const { value } = await phone.answer(one.id, await phone.proof(one.id));
  expect(value).toMatchObject({ state: 'answered', answeredBy: `device:${phone.id}` });
  expect(await call).toBe('served');
  expect(await there()).toBe(false);
});

const LIES: [string, Lie][] = [
  ['without the person', { without: FLAGS.uv }],
  ['with a counter that did not move', { signCount: 0 }],
  ['L24 AC 37: of another ceremony', { type: 'webauthn.create' }],
  ['L24 AC 37: from another page', { origin: 'https://evil.example' }],
];
it('L24 AC 14, AC 37: an assertion that is not right is refused, and its challenge is gone', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const { call, one, there } = await parked(t, phone);
  for (const [what, lie] of LIES) {
    const before = await phone.challengeOf(one.id);
    const refused = phone.answer(one.id, await phone.proof(one.id, lie));
    await expect(refused, what).rejects.toMatchObject({ code: 'remote.verification_failed' });
    const after = await phone.challengeOf(one.id);
    expect(after?.challengeId, what).toBeDefined();
    expect(after?.challengeId, what).not.toBe(before?.challengeId);
    expect(await there(), what).toBe(true);
  }
  await answer(t, one, 'deny');
  expect(await call).toBe('remote.call_denied');
});

it('L24 AC 14: a device confirms no call of another device', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const tablet = await trusted(t, remote);
  const { call, one } = await parked(t, phone);
  const stolen = await phone.proof(one.id);
  await expect(tablet.answer(one.id, stolen)).rejects.toMatchObject({
    code: 'approval.forbidden_principal',
  });
  // Nor with its own finger on the challenge of the other one, which it still cannot use up.
  expect(await phone.challengeOf(one.id)).toMatchObject({ challengeId: stolen.challengeId });
  expect(await settled(phone.answer(one.id, stolen))).toBe('served');
  expect(await call).toBe('served');
});

it('L24 AC 14: a call that nobody answers in ten minutes expires', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const { call, one, there } = await parked(t, phone);
  await pass(t, phone.client, 10 * MINUTE - 1);
  expect(await waiting(t)).toHaveLength(1);
  t.clock.advance(1);
  expect(await call).toBe('remote.call_expired');
  await expect(answer(t, one)).rejects.toMatchObject({ code: 'approval.expired' });
  expect(await there()).toBe(true);
});

it('L24 AC 37: one assertion counts once', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const first = await parked(t, phone);
  const proof = await phone.proof(first.one.id);
  await phone.answer(first.one.id, proof);
  await expect(phone.answer(first.one.id, proof)).rejects.toMatchObject({
    code: 'remote.verification_failed',
  });
  await first.call;
  const second = await parked(t, phone);
  await expect(phone.answer(second.one.id, proof)).rejects.toMatchObject({
    code: 'remote.verification_failed',
  });
  await answer(t, second.one, 'deny');
  await second.call;
});

const locked = { code: 'remote.verification_required' };
it('L24 AC 15: a device that did nothing for 15 minutes is locked, on each connection', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const work = () => phone.client.conversations.create({ kind: 'channel', title: 'x', agentIds: [] } as never); // prettier-ignore
  const state = async () => ((await settled(work())) === locked.code ? 'locked' : 'open');
  await pass(t, phone.client, 15 * MINUTE - 1);
  // A command that Koda takes counts from now again.
  expect(await state()).toBe('open');
  await pass(t, phone.client, 15 * MINUTE - 1);
  expect(await state()).toBe('open');
  await pass(t, phone.client, 15 * MINUTE);
  expect(await refusal(work())).toMatchObject({
    ...locked,
    messageRef: { params: { challengeId: expect.any(String), challenge: expect.any(String) } },
  });
  // What it reads is not locked, and does not open it.
  await phone.client.workflow.get({});
  expect(await state()).toBe('locked');

  await phone.reconnect();
  expect(await state()).toBe('locked');
  await expect(phone.unlock({ without: FLAGS.uv })).rejects.toMatchObject({
    code: 'remote.verification_failed',
  });
  expect(await state()).toBe('locked');
  const { value } = await phone.unlock();
  expect(Date.parse(value.verifiedUntil)).toBe(t.clock.now() + 15 * MINUTE);
  expect(await state()).toBe('open');
});

it('L24 AC 15: a challenge of the lock counts once and for two minutes, and a new Core is locked', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  await pass(t, phone.client, 15 * MINUTE);
  const ask = async () => {
    const refused = await refusal(phone.client.workflow.addLabel({ name: 'no', hue: 1 }));
    expect(refused).toMatchObject(locked);
    return challengeIn(refused);
  };
  const verify = ({ challengeId = '', challenge = '' }: Record<string, string>) => {
    const proof = { challengeId, assertion: phone.own.get(challenge) };
    return { proof, end: settled(phone.client.remote.verify(proof)) };
  };
  const late = await ask();
  await pass(t, phone.client, 2 * MINUTE);
  expect(await verify(late).end).toBe('remote.verification_failed');
  const used = verify(await ask());
  expect(await used.end).toBe('served');
  expect(await settled(phone.client.remote.verify(used.proof))).toBe('remote.verification_failed');

  await t.restart();
  await expect.poll(async () => (await t.client.remote.status({})).state, POLL).toBe('listening');
  await phone.reconnect();
  await ask();
});

it('L24 AC 30: a device registers in the window of the desktop, once', async () => {
  const { t, remote } = await open();
  const { id, client, phone } = await remote.device(EVERY);
  const register = (own = createAuthenticator(remote.origin)) =>
    settled(
      client.remote.devices.registerWebauthn(
        own.create(registrationChallenge(phone.transport.handshakeHash)),
      ),
    );
  const allow = () => t.client.remote.devices.allowWebauthnRegistration({ id });
  const device = async () => (await t.client.remote.devices.list({})).find((one) => one.id === id);

  expect(await register()).toBe('remote.webauthn_not_allowed');
  await allow();
  await pass(t, client, 5 * MINUTE);
  expect(await register()).toBe('remote.webauthn_not_allowed');
  // What was signed for another connection is no answer here.
  await allow();
  const foreign = createAuthenticator(remote.origin).create(registrationChallenge(new Uint8Array(32))); // prettier-ignore
  expect(await settled(client.remote.devices.registerWebauthn(foreign))).toBe('remote.webauthn_invalid'); // prettier-ignore
  expect(await register()).toBe('remote.webauthn_not_allowed');

  await allow();
  expect(await register()).toBe('served');
  expect(await register()).toBe('remote.webauthn_exists');
  await expect(allow()).rejects.toMatchObject({ code: 'remote.webauthn_exists' });

  await t.client.remote.devices.update({ id, confirmOnDevice: true });
  expect(await device()).toMatchObject({ confirmOnDevice: true, webauthnRegistered: true });
  const { value } = await t.client.remote.devices.clearWebauthn({ id });
  expect(value).toMatchObject({ confirmOnDevice: false, webauthnRegistered: false });
  expect(t.db.prepare('select confirm_on_device from remote_devices').pluck().get()).toBe(0);
  const update = t.client.remote.devices.update({ id, confirmOnDevice: true });
  await expect(update).rejects.toMatchObject({ code: 'remote.webauthn_missing' });
});

it('L24 AC 30: a second credential confirms nothing', async () => {
  const { t, remote } = await open();
  const phone = await trusted(t, remote);
  const thief = createAuthenticator(remote.origin);
  const challenge = registrationChallenge(phone.phone.transport.handshakeHash);
  const second = phone.client.remote.devices.registerWebauthn(thief.create(challenge));
  await expect(second).rejects.toMatchObject({ code: 'remote.webauthn_exists' });
  const { call, one } = await parked(t, phone);
  const asks = await phone.challengeOf(one.id);
  if (!asks) throw new Error('no challenge');
  const proof = { challengeId: asks.challengeId, assertion: thief.get(asks.challenge) };
  expect(await settled(phone.answer(one.id, proof))).toBe('remote.verification_failed');
  await answer(t, one, 'deny');
  await call;
});

it('L24 AC 31: the credential of a pairing becomes the credential of the device', async () => {
  const { t, remote } = await open();
  const own = createAuthenticator(remote.origin, 'EdDSA');
  const { id } = await remote.pair(EVERY, undefined, async (client, phone, pairingId) => {
    const challenge = registrationChallenge(phone.transport.handshakeHash);
    await client.remote.pairing.registerWebauthn({ pairingId, ...own.create(challenge) });
    expect(await t.client.remote.devices.list({})).toEqual([]);
  });
  expect(await t.client.remote.devices.list({})).toMatchObject([{ id, webauthnRegistered: true }]);
  const kept = t.db.prepare('select webauthn_cred_id from remote_devices').pluck().get();
  expect(own.id.equals(kept as Uint8Array)).toBe(true);
  expect(t.db.prepare('select webauthn_json from remote_pairings').pluck().get()).toBeNull();
});

it('L24 AC 31: a pairing that the person refuses leaves no credential', async () => {
  const { t, remote } = await open();
  const own = createAuthenticator(remote.origin);
  const refused = remote.pair(EVERY, undefined, async (client, phone, pairingId) => {
    const challenge = registrationChallenge(phone.transport.handshakeHash);
    await client.remote.pairing.registerWebauthn({ pairingId, ...own.create(challenge) });
    expect(t.db.prepare('select webauthn_json from remote_pairings').pluck().get()).not.toBeNull();
    await t.client.remote.pairing.reject({ pairingId });
  });
  await expect(refused).rejects.toMatchObject({ code: 'remote.pairing_invalid' });
  expect(t.db.prepare('select webauthn_json from remote_pairings').pluck().all()).toEqual([null]);
  expect(await t.client.remote.devices.list({})).toEqual([]);
});
