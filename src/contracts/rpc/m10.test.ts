import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as z from 'zod';
import { ApprovalSchema } from '../entities/approval';
import { ConversationSchema } from '../entities/conversation';
import {
  type HostAutonomyStatusSchema,
  type HostDetailViewSchema,
  HostInputSchema,
  type HostOwedViewSchema,
  type HostViewSchema,
} from '../entities/hosts';
import {
  DeviceScopesSchema,
  type DeviceViewSchema,
  type PairingProgressSchema,
  type RemoteStatusSchema,
} from '../entities/remote';
import { SecretMetaSchema } from '../entities/vault';
import { hostMeta } from '../host-meta';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { remoteMeta } from '../remote-meta';
import type * as views from '../views';
import { answer } from './approvals';
import { guardrailsMeta } from './guardrails-meta';
import { cloneOnHost, hostsContract } from './hosts';
import { remoteContract } from './remote';
import { vaultContract, vaultMeta } from './vault';

const ULID = '01JF0000000000000000000000';
const OTHER = '01JF0000000000000000000001';
const device = `dev_${ULID}`;
const host = `hst_${ULID}`;
const all: Record<string, ProcedureMeta> = { ...remoteMeta, ...hostMeta };
const meta = (path: string) => {
  const found = all[path];
  if (!found) throw new TypeError(`${path} has no metadata`);
  return resolveMeta(found);
};
const accepts = (procedure: unknown, value: unknown) =>
  (procedure as { '~orpc': { inputSchema: { safeParse(v: unknown): { success: boolean } } } })[
    '~orpc'
  ].inputSchema.safeParse(value).success;
const pathsWith = (test: (m: ReturnType<typeof meta>) => boolean) =>
  Object.keys(all)
    .filter((path) => test(meta(path)))
    .sort();

/** An optional field without its `undefined`, as `provider.test.ts` compares views. */
type Defined<T> = T extends object ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> } : T;

describe('the M10 contract (contract 0.11): remote access', () => {
  it('L24 §3.1: the pairing connection reaches three calls and nothing else', () => {
    const pairing = Object.keys(remoteMeta).filter((path) =>
      (all[path]?.principals ?? []).includes('pairing'),
    );
    expect(pairing.sort()).toEqual([
      'remote.pairing.claim',
      'remote.pairing.registerWebauthn',
      'remote.pairing.result',
    ]);
  });

  it('L24 §3.4: only this computer turns the server on, pairs and changes other devices', () => {
    const remote = pathsWith((m) => m.access !== 'local-only').filter((p) =>
      p.startsWith('remote'),
    );
    expect(remote).toEqual([
      'remote.devices.list',
      'remote.devices.registerWebauthn',
      'remote.devices.revoke',
      'remote.devices.update',
      'remote.push.subscribe',
      'remote.push.unsubscribe',
      'remote.status',
      'remote.verify',
    ]);
    expect(all['remote.devices.list']).toMatchObject({ scope: 'manage' });
  });

  it('L24 §5.6: a device changes only its own notifications, and leaves only by itself', () => {
    const { accessFor: update } = meta('remote.devices.update');
    const { accessFor: revoke } = meta('remote.devices.revoke');
    const self = `device:${device}` as const;
    expect(update?.({ id: device, notifications: false }, undefined, self)).toBe('remote-allowed');
    expect(update?.({ id: device, name: undefined, notifications: true }, undefined, self)).toBe(
      'remote-allowed',
    );
    for (const input of [
      { id: device, notifications: true, scopes: ['read', 'manage'] },
      { id: device, confirmOnDevice: true },
      { id: `dev_${OTHER}`, notifications: false },
    ])
      expect(update?.(input, undefined, self), JSON.stringify(input)).toBe('local-only');
    expect(revoke?.({ id: device }, undefined, self)).toBe('remote-allowed');
    expect(revoke?.({ id: `dev_${OTHER}` }, undefined, self)).toBe('local-only');
  });

  it('L24 §5.4: a code, its digits and a proof are never logged or kept for a replay', () => {
    expect(pathsWith((m) => m.sensitive).filter((path) => path.startsWith('remote'))).toEqual([
      'remote.pairing.claim',
      'remote.pairing.result',
      'remote.pairing.start',
      'remote.push.subscribe',
      'remote.verify',
    ]);
  });

  it('refuses a pairing nobody confirmed and a set of scopes without read', () => {
    const { approve, claim } = remoteContract.pairing;
    const ok = {
      pairingId: `pai_${ULID}`,
      sasConfirmed: true,
      scopes: ['read', 'chat'],
      expiresInDays: 30,
    };
    expect(accepts(approve, ok)).toBe(true);
    expect(accepts(approve, { ...ok, sasConfirmed: false })).toBe(false);
    expect(accepts(approve, { ...ok, scopes: ['approve'] })).toBe(false);
    expect(DeviceScopesSchema.safeParse(['read', 'read']).success).toBe(false);
    const phone = { token: 'A'.repeat(43), name: 'Phone', platform: 'ios' };
    expect(accepts(claim, phone)).toBe(true);
    expect(accepts(claim, { ...phone, token: 'A'.repeat(42) })).toBe(false);
    expect(accepts(claim, { ...phone, name: 'Pho\u0007ne' })).toBe(false);
  });

  it('L24 §5.9: an answer carries the challenge and the whole assertion', () => {
    const proof = {
      challengeId: 'c'.repeat(22),
      assertion: {
        credentialId: 'AQID',
        clientDataJSON: 'AQID',
        authenticatorData: 'AQID',
        signature: 'AQID',
      },
    };
    const input = { approvalId: `apr_${ULID}`, answer: 'allow-once' };
    expect(accepts(answer, { ...input, userVerification: proof })).toBe(true);
    expect(accepts(answer, { ...input, userVerification: 'proof' })).toBe(false);
    expect(
      accepts(answer, { ...input, userVerification: { ...proof, challengeId: undefined } }),
    ).toBe(false);
    const challenge = ApprovalSchema.shape.deviceChallenge;
    const at = '2026-12-31T12:00:00.000Z';
    expect(
      challenge.safeParse({ challengeId: 'c'.repeat(22), challenge: 'A'.repeat(43), expiresAt: at })
        .success,
    ).toBe(true);
    expect(challenge.safeParse(undefined).success).toBe(true);
    expect(resolveMeta(guardrailsMeta['approvals.answer']).maxInputBytes).toBeGreaterThanOrEqual(
      32_768,
    );
  });
});

describe('the M10 contract (contract 0.11): hosts', () => {
  it('L24b §3.1: a device reads, probes, disconnects and closes; it adds nothing', () => {
    const remote = pathsWith((m) => m.access !== 'local-only').filter((p) => p.startsWith('host'));
    expect(remote).toEqual([
      'hosts.autonomyStatus',
      'hosts.disconnect',
      'hosts.forwards.close',
      'hosts.forwards.list',
      'hosts.forwards.open',
      'hosts.get',
      'hosts.list',
      'hosts.metrics',
      'hosts.owed',
      'hosts.probe',
      'hosts.reattachMirror',
      'hosts.resolveDeferred',
    ]);
    expect(all['hosts.resolveDeferred']).toMatchObject({ scope: 'approve' });
    expect(meta('code.cloneOnHost').access).toBe('remote-with-approval');
  });

  it('L24b §5.9: a forward asks unless the host was seen listening on its own loopback', () => {
    const { accessFor } = meta('hosts.forwards.open');
    const who = `device:${device}` as const;
    const seen = { detected: true };
    expect(accessFor?.({}, seen, who)).toBe('remote-allowed');
    expect(accessFor?.({ remoteHost: '::1' }, seen, who)).toBe('remote-allowed');
    expect(accessFor?.({ remoteHost: '10.0.0.8' }, seen, who)).toBe('remote-with-approval');
    expect(accessFor?.({}, { detected: false }, who)).toBe('remote-with-approval');
    expect(accessFor?.({}, undefined, who)).toBe('remote-with-approval');
  });

  it('L24b §5.1: an address or a user can never become an option of a program', () => {
    const draft = {
      name: 'mini',
      address: 'mini.local',
      username: 'ana',
      auth: 'agent',
      mode: 'agentless',
    };
    const parsed = HostInputSchema.safeParse(draft);
    expect(parsed.error?.issues ?? []).toEqual([]);
    for (const patch of [
      { address: '-oProxyCommand=x' },
      { address: 'a b' },
      { address: 'ana@mini' },
      { username: '-l' },
      { address: undefined },
      { name: ' ' },
    ])
      expect(HostInputSchema.safeParse({ ...draft, ...patch }).success, JSON.stringify(patch)).toBe(
        false,
      );
  });

  it('L24b §5.3, §5.23, §5.33: what cannot be undone needs its own confirmation', () => {
    expect(accepts(hostsContract.abandon, { id: host, confirm: true })).toBe(true);
    expect(accepts(hostsContract.abandon, { id: host })).toBe(false);
    const automation = `aut_${ULID}`;
    expect(accepts(hostsContract.takeOverAutomation, { automationId: automation })).toBe(false);
    expect(accepts(hostsContract.trustKey, { id: host, sha256: 'x' })).toBe(false);
    expect(accepts(hostsContract.updateCore, { id: host })).toBe(false);
    const autonomy = { id: host, enabled: true };
    expect(accepts(hostsContract.setAutonomy, { ...autonomy, webhookBase: 'http://a.b' })).toBe(
      false,
    );
    expect(accepts(hostsContract.setAutonomy, { ...autonomy, orphanDays: 0 })).toBe(false);
    expect(accepts(cloneOnHost, { hostId: host, url: '' })).toBe(false);
  });

  it('L03 §5.3: only this computer lets a sign-in leave for a host, and the list says so', () => {
    const allow = vaultMeta['secrets.setAllowOnHosts'];
    expect(resolveMeta(allow)).toMatchObject({ access: 'local-only', sensitive: false });
    expect(accepts(vaultContract.secrets.setAllowOnHosts, { id: `sec_${ULID}`, allow: true })).toBe(
      true,
    );
    expect(accepts(vaultContract.secrets.setAllowOnHosts, { id: `sec_${ULID}` })).toBe(false);
    expect(SecretMetaSchema.shape.allowOnHosts.safeParse(undefined).success).toBe(false);
  });

  it('L24b §5.24: a conversation says of which host it is a copy', () => {
    const { mirror } = ConversationSchema.shape;
    expect(mirror.safeParse({ hostId: host, syncState: 'behind' }).success).toBe(true);
    expect(mirror.safeParse({ hostId: host, syncState: 'lost' }).success).toBe(false);
  });
});

describe('the views of M10', () => {
  it('are what the contract returns', () => {
    expectTypeOf<
      Defined<z.infer<typeof HostViewSchema>> extends views.HostView ? 1 : 0
    >().toEqualTypeOf<1>();
    expectTypeOf<
      Defined<z.infer<typeof HostDetailViewSchema>> extends views.HostDetailView ? 1 : 0
    >().toEqualTypeOf<1>();
    expectTypeOf<
      Defined<z.infer<typeof HostOwedViewSchema>> extends views.HostOwedView ? 1 : 0
    >().toEqualTypeOf<1>();
    expectTypeOf<
      Defined<z.infer<typeof HostAutonomyStatusSchema>> extends views.HostAutonomyStatus ? 1 : 0
    >().toEqualTypeOf<1>();
    expectTypeOf<
      Defined<z.infer<typeof DeviceViewSchema>> extends views.DeviceView ? 1 : 0
    >().toEqualTypeOf<1>();
    expectTypeOf<
      Defined<z.infer<typeof RemoteStatusSchema>> extends views.RemoteStatus ? 1 : 0
    >().toEqualTypeOf<1>();
    expectTypeOf<
      Defined<z.infer<typeof PairingProgressSchema>> extends views.PairingProgress ? 1 : 0
    >().toEqualTypeOf<1>();
  });
});
