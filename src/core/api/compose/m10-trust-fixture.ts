import { expect } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { DEVICE_SCOPES, type DeviceScope } from '@koda/contracts/procedure-meta';
import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { KodaClient } from '@koda/contracts/rpc';
import { createAuthenticator, type Lie } from '../../../../test/fixtures/m10-authenticator';
import { registrationChallenge } from '../../remote';
import type { Desktop } from './m4-fixture';
import { POLL, type remoteOf } from './m10-remote-fixture';

/** Phones that the person trusts with more, against a composed Core. */

type Remote = Awaited<ReturnType<typeof remoteOf>>;
const STEP = 20_000;
export const EVERY = [...DEVICE_SCOPES];

/** How a call ended that must not work. */
export const refusal = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => toKodaError(error),
  );
export const challengeIn = (refused: Awaited<ReturnType<typeof refusal>>) =>
  (refused?.messageRef.params ?? {}) as Record<string, string>;
/** The questions about calls of devices that wait. */
export async function waiting(t: Desktop): Promise<Approval[]> {
  const { items } = await t.client.approvals.list({ state: 'pending', kind: 'remote_call' });
  return items;
}
/** The next question, once it is there. */
export async function asked(t: Desktop, path: string): Promise<Approval> {
  const find = async () => (await waiting(t)).find(({ target }) => target === path);
  await expect.poll(find, POLL).toBeDefined();
  const found = await find();
  if (!found) throw new Error(`nobody asked for ${path}`);
  return found;
}
export const answer = (t: Desktop, one: Pick<Approval, 'id'>, say: ApprovalAnswer = 'allow-once') =>
  t.client.approvals.answer({ approvalId: one.id, answer: say });

/** Time passes while the phone stays there: it answers what Koda sends to see that it is alive. */
export async function pass(t: Desktop, client: KodaClient, ms: number) {
  for (let left = ms; left > 0; left -= STEP) {
    t.clock.advance(Math.min(left, STEP));
    for (const _ of [1, 2]) await client.workflow.get({});
  }
}

/** A phone with a biometric credential, which confirms its own calls when `optIn` is set. */
export async function trusted(
  t: Desktop,
  remote: Remote,
  { scopes = EVERY, optIn = true }: { scopes?: DeviceScope[]; optIn?: boolean } = {},
) {
  const device = await remote.device(scopes);
  const own = createAuthenticator(remote.origin);
  await t.client.remote.devices.allowWebauthnRegistration({ id: device.id });
  const challenge = registrationChallenge(device.phone.transport.handshakeHash);
  await device.client.remote.devices.registerWebauthn(own.create(challenge));
  if (optIn) await t.client.remote.devices.update({ id: device.id, confirmOnDevice: true });

  let { client } = device;
  /** What the phone says when it is told to look at its finger again. */
  async function unlock(lie: Lie = {}) {
    const refused = await refusal(client.workflow.addLabel({ name: 'locked', hue: 1 }));
    expect(refused).toMatchObject({ code: 'remote.verification_required' });
    const { challengeId = '', challenge: ask = '' } = challengeIn(refused);
    return client.remote.verify({ challengeId, assertion: own.get(ask, lie) });
  }
  if (optIn) await unlock();

  /** The challenge in what this phone sees of the question. */
  const challengeOf = async (approvalId: Approval['id']) =>
    (await client.approvals.get({ approvalId })).deviceChallenge;
  async function proof(approvalId: Approval['id'], lie: Lie = {}) {
    const one = await challengeOf(approvalId);
    if (!one) throw new Error('no challenge in the view');
    return { challengeId: one.challengeId, assertion: own.get(one.challenge, lie) };
  }
  return {
    ...device,
    own,
    unlock,
    challengeOf,
    proof,
    get client() {
      return client;
    },
    async reconnect() {
      const next = await remote.open(device.key);
      client = next.client;
      return next;
    },
    answer: (approvalId: Approval['id'], userVerification?: Awaited<ReturnType<typeof proof>>, say: ApprovalAnswer = 'allow-once') => // prettier-ignore
      client.approvals.answer({ approvalId, answer: say, ...(userVerification ? { userVerification } : {}) }), // prettier-ignore
  };
}
