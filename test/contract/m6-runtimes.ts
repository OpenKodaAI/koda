import { expect } from 'vitest';
import type { EnforcementView } from '@koda/contracts/entities/guardrails';
import { CliRuntimeSchema } from '@koda/contracts/entities/provider';
import { AGENT_CLI_KINDS } from '@koda/contracts/providers/agent-clis';
import type { ContractBackend } from './transport';
import { refusal } from './m6-local';

export async function providerRegistration(client: ContractBackend['client'], real: boolean) {
  const input = {
    kind: 'acp' as const,
    name: 'New test peer',
    acp: { command: '/mock/bin/test-peer', args: ['--stdio'] },
    idempotencyKey: '01JM0CK0000000000000000093',
  };
  const base = { kind: input.kind, name: input.name };
  for (const invalid of [
    base,
    { ...base, acp: input.acp, brand: 'openai' as const },
    { ...base, acp: input.acp, baseUrl: 'https://example.invalid' },
  ]) {
    await refusal(client.providers.addConnection(invalid), 'rpc.invalid_input');
  }
  if (real) {
    await refusal(client.providers.addConnection(input), 'runtime.not_installed');
    expect((await client.providers.list({})).some((row) => row.name === input.name)).toBe(false);
    return;
  }
  const added = await client.providers.addConnection(input);
  expect(await client.providers.addConnection(input)).toEqual(added);
  await refusal(
    client.providers.addConnection({ ...input, name: 'Another' }),
    'idempotency.conflict',
  );
  const { id } = added.value;
  const matches = (await client.runtimes.list({})).filter((r) => r.acpAgent?.connectionId === id);
  expect(matches).toHaveLength(1);
  expect(matches[0]?.acpAgent).toMatchObject({
    trusted: false,
    command: input.acp.command,
    args: input.acp.args,
  });
  await refusal(
    client.providers.addCredential({ connectionId: id, kind: 'cli', label: 'Before review' }),
    'runtime.disclosure_required',
  );
  await client.providers.removeConnection({ id });
  expect((await client.runtimes.list({})).some((r) => r.acpAgent?.connectionId === id)).toBe(false);
}

export async function demoInstalls({ client, files }: ContractBackend) {
  const { app, code, runtimes, providers } = client;
  const kind = 'codex';
  const flag = { kind, enabled: true } as const;
  expect(await runtimes.list({})).toHaveLength(AGENT_CLI_KINDS.length);
  await expect(runtimes.setFlag(flag)).rejects.toMatchObject({
    code: 'runtime.disclosure_required',
  });
  const detected = await runtimes.detect({ kind });
  expect(detected.value.some((r) => r.kind === kind)).toBe(true);
  const hostId = 'hst_01JM0CK0000000000000000082';
  expect((await runtimes.list({ hostId })).find((r) => r.kind === kind)).toMatchObject({
    hostId,
    installed: false,
    credentials: [],
  });
  await expect(runtimes.detect({ hostId, kind })).rejects.toMatchObject({ code: 'host.offline' });
  const installer = await runtimes.openInstaller({ kind });
  const terminal = (await code.listTerminals({})).find((t) => t.id === installer.value.terminalId);
  expect(terminal).toMatchObject({ kind: 'signin', state: 'running' });
  await code.closeTerminal({ id: installer.value.terminalId });
  if (!files) throw new Error('Missing virtual picker');
  files.offer({ name: 'codex', bytes: new Uint8Array() });
  const [path] = (await app.pickGrants({ kind: 'file' })).value.grants;
  if (!path) throw new Error('Missing executable grant');
  expect((await runtimes.setPath({ kind, path })).value.supported).toBe(true);
  await expect(runtimes.setPath({ kind, path })).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  const accepted = await runtimes.setFlag({ ...flag, disclosureVersion: 1 });
  expect(accepted.value).toMatchObject({ flagEnabled: true, disclosureAccepted: true });
  const login = { runtime: kind, isolated: false } as const;
  const { value: id } = await runtimes.addLogin(login);
  await expect(runtimes.addLogin(login)).rejects.toMatchObject({
    code: 'runtime.system_login_exists',
  });
  const isolatedInput = { ...login, isolated: true, idempotencyKey: '01JM0CK0000000000000000084' };
  const isolated = await runtimes.addLogin(isolatedInput);
  expect(await runtimes.addLogin(isolatedInput)).toEqual(isolated);
  expect(isolated.value.credentialId).not.toEqual(id.credentialId);
  expect((await runtimes.probe(id)).value.signedIn).toBe(false);
  const {
    value: { terminalId },
  } = await runtimes.signIn(id);
  await code.writeTerminal({ id: terminalId, data: 'demo-input' });
  const reader = (await code.attachTerminal({ id: terminalId }))[Symbol.asyncIterator]();
  const snapshot = (await reader.next()).value;
  expect(JSON.stringify(snapshot)).not.toContain('demo-input');
  await reader.return?.();
  expect((await runtimes.probe(id)).value.signedIn).toBe(false);
  await code.writeTerminal({ id: terminalId, data: '\r' });
  const probe = await runtimes.probe(id);
  expect(probe.value.signedIn).toBe(true);
  expect(probe.value.models).toBeGreaterThan(0);
  expect((await runtimes.probe(isolated.value)).value.signedIn).toBe(false);
  const options = await providers.subscriptionOptions({});
  expect(options.find((o) => o.runtime === kind)).toMatchObject({
    brand: 'openai',
    installed: true,
    signedIn: true,
    flagEnabled: true,
    disclosureAccepted: true,
  });
  const caps = await runtimes.capabilities(id);
  expect(caps.models).toHaveLength(probe.value.models);
  expect(caps).toMatchObject({ steer: 'native', compact: true, resume: true });
  await runtimes.setFlag({ kind, enabled: false });
  await expect(runtimes.signIn(id)).rejects.toMatchObject({ code: 'runtime.disclosure_required' });
}

export async function demoConsent({ client }: ContractBackend) {
  const { agents, guardrails } = client;
  const agent = (await agents.list({})).items.find((a) => a.name === 'Rune');
  if (!agent) throw new Error('Missing runtime fixture');
  const target = { agentId: agent.id };
  const view = await guardrails.enforcement(target);
  expect(view).toMatchObject({
    agentId: agent.id,
    runtime: 'claude-cli',
    guarantee: 'partial',
  });
  expect(view.rows).toHaveLength(13);
  expect(view.rows.find((r) => r.guardrail === 'approval')).toMatchObject({
    level: 'N',
    noteKey: 'own_config',
  });
  await checkConsent(client, view);
}

export async function checkConsent(
  { guardrails, runtimes }: ContractBackend['client'],
  view: EnforcementView,
) {
  const runtime = CliRuntimeSchema.parse(view.runtime);
  const target = { agentId: view.agentId };
  expect(view.fullAccess).toMatchObject({ ackRequired: true, ackVersion: 1 });
  const rows = view.fullAccess.unenforced.map(({ guardrail: key, level: letter }) => ({
    key,
    letter,
  }));
  expect(rows.length).toBeGreaterThan(1);
  await expect(
    runtimes.acknowledgeFullAccess({
      target: { ...target, sessionId: 'ses_01JM0CK0000000000000000082' },
      rows,
      ackVersion: 1,
    }),
  ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  await expect(
    runtimes.acknowledgeFullAccess({ target, rows: rows.slice(1), ackVersion: 1 }),
  ).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  expect((await guardrails.enforcement(target)).fullAccess.ackRequired).toBe(true);
  expect(
    (await runtimes.acknowledgeFullAccess({ target, rows, ackVersion: 1 })).value.ackId,
  ).toMatch(/^fac_/);
  expect((await guardrails.enforcement(target)).fullAccess.ackRequired).toBe(false);
  expect((await runtimes.revokeFullAccess({ runtime })).value.ok).toBe(true);
  expect((await guardrails.enforcement(target)).fullAccess.ackRequired).toBe(true);
}

export async function demoAcp({ client }: ContractBackend) {
  const { runtimes } = client;
  const { value: agent } = await runtimes.addAcpAgent({
    name: 'Local test peer',
    command: '/mock/bin/peer',
    args: ['--stdio'],
  });
  expect(agent.trusted).toBe(false);
  const id = agent.id;
  await expect(runtimes.detect({ kind: `acp:${id}` })).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await expect(runtimes.trustAcpAgent({ id, reviewHash: 'a'.repeat(64) })).rejects.toMatchObject({
    code: 'runtime.ack_stale',
  });
  expect((await runtimes.trustAcpAgent({ id, reviewHash: agent.reviewHash })).value.trusted).toBe(
    true,
  );
  const kind = 'acp:' + agent.id;
  expect(
    (await runtimes.detect({})).value.some((entry) => entry.kind === kind && entry.installed),
  ).toBe(true);
  expect(
    (await runtimes.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 })).value.kind,
  ).toEqual(kind);
}
