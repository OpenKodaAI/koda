import { expect, it } from 'vitest';
import { mockTransport, LEGS } from './transport';
import { refusal, unknown } from './m6-local';
import { drivenAgent } from './seed';
import { feedSince, head } from './behaviour-feed';
import { ContractViolation } from './validating-client';

it('L04 §3: Providers creates isolated CLI credentials even with an existing system login', async () => {
  const backend = await mockTransport('empty');
  try {
    const { providers, runtimes } = backend.client;
    const id = (await providers.list({})).find((p) => p.brand === 'openai')?.id;
    if (!id) throw new Error('Missing OpenAI connection');
    const input = { connectionId: id, kind: 'cli' as const, label: 'New login' };
    await runtimes.detect({ kind: 'codex' });
    await runtimes.setFlag({ kind: 'codex', enabled: true, disclosureVersion: 1 });
    const system = await runtimes.addLogin({ runtime: 'codex', isolated: false });
    await refusal(
      providers.addCredential({ ...input, secretFormId: 'sfm_01JM0CK0000000000000000094' }),
      'provider.subscription_unsupported',
    );
    const extra = await providers.addCredential(input);
    const row = (await runtimes.list({})).find((r) => r.kind === 'codex');
    expect(row?.credentials).toEqual([
      expect.objectContaining({ id: system.value.credentialId, isolated: false }),
      expect.objectContaining({ id: extra.value.id, isolated: true }),
    ]);
  } finally {
    await backend.close();
  }
});

it('L05 AC 17: Providers resolves one trusted ACP agent and refuses an ambiguous login', async () => {
  const backend = await mockTransport('empty');
  try {
    const { providers, runtimes } = backend.client;
    const peer = { name: 'Private peer', command: '/mock/bin/peer', args: ['--stdio'] };
    const { value: agent } = await runtimes.addAcpAgent(peer);
    await runtimes.trustAcpAgent({ id: agent.id, reviewHash: agent.reviewHash });
    const kind = `acp:${agent.id}` as const;
    await runtimes.detect({ kind });
    await runtimes.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 });
    const input = { connectionId: agent.connectionId, kind: 'cli' as const, label: 'Peer one' };
    const login = await providers.addCredential(input);
    expect((await runtimes.list({})).find((r) => r.kind === kind)?.credentials).toMatchObject([
      { id: login.value.id, isolated: true },
    ]);
    await runtimes.addAcpAgent({ ...peer, name: 'Other peer', connectionId: agent.connectionId });
    await refusal(
      providers.addCredential({ ...input, label: 'Peer two' }),
      'provider.subscription_unsupported',
    );
  } finally {
    await backend.close();
  }
});

for (const leg of LEGS) {
  it.skipIf(!leg.enabled)(
    `L05 §3: consent errors respect the participant boundary on ${leg.name}`,
    async () => {
      const backend = await leg.factory('team');
      try {
        const { client } = backend;
        const { guardrails, runtimes, vault, agents } = client;
        if ((await vault.status({})).state !== 'unlocked')
          await vault.setup({ method: 'passphrase', passphrase: 'contract fixture only' });
        const member = await drivenAgent(client);
        const other = (await agents.list({})).items.find((a) => a.id !== member.id);
        if (!other) throw new Error('Missing second team member');
        const {
          value: { id: conversationId },
        } = await client.conversations.create({ kind: 'dm', agentIds: [member.id] });
        const {
          value: { sessionId },
        } = await client.sessions.clear({ conversationId });
        const missing = 'agt_' + unknown;
        const grant = (agentId: string, session?: string) =>
          runtimes.acknowledgeFullAccess({
            target: session ? { sessionId: session, agentId } : { agentId },
            rows: [{ key: 'egress', letter: 'N' }],
            ackVersion: 1,
          });
        expect((await guardrails.enforcement({ agentId: member.id, sessionId })).runtime).toBe(
          'native',
        );
        const start = await head(client);
        await refusal(grant(missing), 'agent.not_found');
        await refusal(grant(other.id, sessionId), 'runtime.blocked_by_policy');
        await refusal(grant(missing, sessionId), 'runtime.blocked_by_policy');
        await refusal(grant(member.id, 'ses_' + unknown), 'runtime.blocked_by_policy');
        await refusal(runtimes.capabilities({ agentId: missing }), 'agent.not_found');
        await refusal(guardrails.enforcement({ agentId: missing }), 'agent.not_found');
        await refusal(
          guardrails.enforcement({ agentId: other.id, sessionId }),
          'runtime.blocked_by_policy',
        );
        await refusal(
          guardrails.enforcement({ agentId: missing, sessionId }),
          'runtime.blocked_by_policy',
        );
        expect(
          (await feedSince(client, start)).filter(([topic]) => topic === 'guardrails'),
        ).toEqual([]);
      } finally {
        await backend.close();
      }
    },
  );
}

it('L05 AC 13 a settings write cannot grant disclosure or duplicate a system login', async () => {
  const backend = await mockTransport('empty');
  try {
    const { runtimes, settings, providers } = backend.client;
    await runtimes.detect({ kind: 'codex' });
    await settings.set({ key: 'runtimes.codex', value: true });
    expect(
      (await providers.subscriptionOptions({})).find((r) => r.runtime === 'codex'),
    ).toMatchObject({ disclosureAccepted: false, flagEnabled: false });
    await refusal(
      runtimes.addLogin({ runtime: 'codex', isolated: false }),
      'runtime.disclosure_required',
    );
    await refusal(
      runtimes.openInstaller({ kind: 'acp:acp_01J0000000000000000000000A' }),
      'runtime.no_installer',
    );
  } finally {
    await backend.close();
  }
});
it('L05 AC 12 isolates ACP review forms and rejects reserved environment names before consumption', async () => {
  const backend = await mockTransport('empty');
  try {
    const { runtimes, secrets } = backend.client;
    const {
      value: { requestId: secretFormId },
    } = await secrets.createForm({
      purposeKey: 'providers.add_key',
      fields: [
        { name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
      target: { kind: 'provider-credential' },
    });
    await secrets.submitRequested({ requestId: secretFormId, value: 'contract fixture only' });
    const input = { name: 'Example peer', command: '/mock/peer', args: ['--stdio'] };
    const args = { ...input, env: [{ key: 'EXAMPLE_INPUT', secretFormId }] };
    for (const name of ['Gemini', 'Google', 'Antigravity'])
      await refusal(runtimes.addAcpAgent({ ...args, name }), 'runtime.blocked_by_policy');
    for (const key of [
      'PATH',
      'claude_config_dir',
      'GIT_CONFIG_SYSTEM',
      'LC_ALL',
      'electron_run_as_node',
    ]) {
      await refusal(
        runtimes.addAcpAgent({ ...input, env: [{ key, secretFormId }] }),
        'runtime.blocked_by_policy',
      );
    }
    if (!backend.reconnect) throw new Error('Missing second window');
    const other = await backend.reconnect();
    await refusal(other.runtimes.addAcpAgent(args), 'secure_form.not_found');
    const { value } = await runtimes.addAcpAgent(args);
    expect(value.env).toEqual(['EXAMPLE_INPUT']);
    expect(JSON.stringify(value)).not.toContain(secretFormId);
    await refusal(runtimes.addAcpAgent(args), 'secure_form.answered');
    const invalid = { ...args, env: [...args.env, { key: 'example_input', secretFormId }] };
    await expect(runtimes.addAcpAgent(invalid)).rejects.toBeInstanceOf(ContractViolation);
  } finally {
    await backend.close();
  }
});
