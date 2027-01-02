import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { caller } from '../install/fixture';
import { runtimePeer } from './host-bundle.testing';

/** What the Core of a host learns about its own login (L05 §5.14.3). */

const kind = 'codex';
function peer(...how: [('handler' | 'none' | 'helper')?, boolean?]) {
  const t = migratedTestDb();
  return runtimePeer(t, seedToolRun(t).agentId, ...how);
}

it('L05 §2.5 keeps the signed N when the desktop now expects A for the host', async () => {
  const p = await peer();
  p.facts.mediation = 'none';
  const ackId = await p.grant();
  p.facts.mediation = 'handler';
  const decision = p.policy.dispatch(p.facts);
  expect(decision.mode).toBe('full-access');
  expect(decision.ackId).toBe(ackId);
  expect(decision.view.fullAccess.unenforced).toContainEqual(
    expect.objectContaining({ guardrail: 'taint', level: 'A' }),
  );
  expect(decision).toMatchObject({
    ackRows: expect.arrayContaining([{ key: 'taint', letter: 'N' }]),
  });
});

it('L05 AC 30 names the login of the host, and full access only with the grant for that host', async () => {
  const p = await peer();
  await p.grant('local');
  expect(p.policy.dispatch({ ...p.facts, targetKey: 'local' }).mode).toBe('full-access');
  const login = {
    ...{ credentialId: p.credentialId, kind, installation: kind },
    ...{ configDir: `/host/runtimes/codex/${p.credentialId}`, disclosureVersion: 1 },
    ackVersion: 1,
  };
  expect(p.issue()).toStrictEqual({ ...login, permissionMode: 'auto-edit' });
  const fullAccessAckId = await p.grant();
  const ackRows = p.policy
    .view(p.facts)
    .fullAccess.unenforced.map(({ guardrail: key, level: letter }) => ({ key, letter }))
    .sort((a, b) => a.key.localeCompare(b.key));
  expect(p.issue()).toStrictEqual({
    ...login,
    ...{ permissionMode: 'full-access', fullAccessAckId, ackRows },
  });
  await p.policy.service.revokeFullAccess({ runtime: kind, hostId: p.hostId }, caller);
  expect(p.issue()).toStrictEqual({ ...login, permissionMode: 'auto-edit' });
});

it('L05 AC 30 carries the letters that the person signed, which say what the host may leave open', async () => {
  const [mediated, bare] = [await peer(), await peer('none')];
  await mediated.grant();
  await bare.grant();
  expect(mediated.issue().ackRows).toContainEqual({ key: 'taint', letter: 'A' });
  expect(bare.issue().ackRows).toContainEqual({ key: 'taint', letter: 'N' });
});

it('L05 AC 30 carries no grant with a lower mode, and the mode that the run has there', async () => {
  const p = await peer();
  await p.grant();
  for (const caps of [{ unattended: true }, { tainted: true, unattended: true }]) {
    const login = p.issue({ caps });
    expect(login.permissionMode).toBe('auto-edit');
    expect(login).not.toHaveProperty('fullAccessAckId');
    expect(login).not.toHaveProperty('ackRows');
  }
  expect(p.issue({ mode: 'plan' })).toMatchObject({ permissionMode: 'plan' });
});

it('L05 AC 30 names no folder for the own login of the user of the host', async () => {
  const p = await peer('handler', false);
  expect(p.issue().configDir).toBeNull();
  expect(p.directory).not.toHaveBeenCalled();
});

it('L05 AC 30 plans only, where the program has lost its way to ask', async () => {
  const p = await peer('helper');
  await p.grant();
  expect(p.issue().permissionMode).toBe('full-access');
  p.machine.run = async () => ({ stdout: '2.1.351', code: 0 });
  await p.installs.service.detect({ kind: 'claude-cli', hostId: p.hostId }, caller);
  expect(p.issue().permissionMode).toBe('plan');
});

it('L05 AC 30 refuses an instruction from elsewhere without the consent for that host', async () => {
  const p = await peer();
  expect(() => p.issue({ caps: { external: true } })).toThrow(/runtime.blocked_by_policy/);
  const rows = (['approval', 'scope', 'denylist'] as const).map((key) => ({ key, letter: 'N' }));
  const externalAcks = [{ runtime: kind, targetKey: 'local', rows }];
  expect(() => p.issue({ caps: { external: true }, externalAcks })).toThrow(
    /runtime.blocked_by_policy/,
  );
  expect(
    p.issue({
      caps: { external: true },
      externalAcks: [{ ...externalAcks[0], targetKey: p.hostId }],
    }).permissionMode,
  ).toBe('ask');
});

it('L05 AC 30 looks at the folder, the login and the account again for each run', async () => {
  const p = await peer();
  await p.grant();
  p.directory.mockReturnValueOnce('/other/profile');
  expect(() => p.issue()).toThrow(/runtime.blocked_by_policy/);
  await p.installs.service.setFlag({ kind, enabled: false }, caller);
  expect(() => p.issue()).toThrow(/runtime.disclosure_required/);
  await p.installs.service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);
  p.installs.expired(p.credentialId);
  expect(() => p.issue()).toThrow(/provider.cli_signed_out/);
});

it('L05 AC 30 trusts neither a grant nor a login without its signature', async () => {
  const p = await peer();
  await p.grant();
  p.t.db.conn.exec("update runtime_full_access_acks set mac='unsigned'");
  expect(p.issue()).toMatchObject({ permissionMode: 'ask' });
  expect(p.issue()).not.toHaveProperty('fullAccessAckId');
  expect(p.rowMac.reader.capAtAsk()).toBe(true);
  p.t.db.conn.exec("update runtime_authorizations set mac='unsigned'");
  expect(() => p.issue()).toThrow(/runtime.blocked_by_policy/);
});

it('L05 AC 30 never takes a login of another host for the one that was chosen', async () => {
  const p = await peer();
  const hostId = p.t.ids.next('hst');
  await p.installs.service.detect({ kind, hostId }, caller);
  const {
    value: { credentialId },
  } = await p.installs.service.addLogin({ runtime: kind, hostId, isolated: true }, caller);
  expect(p.installs.facts(credentialId, p.hostId).credentialId).toBe(p.credentialId);
  expect(() => p.issue({ credentialId })).toThrow(/runtime.blocked_by_policy/);
  expect(() => p.issue({ hostId })).toThrow(/runtime.blocked_by_policy/);
  expect(p.issue({ hostId, credentialId }).credentialId).toBe(credentialId);
});
