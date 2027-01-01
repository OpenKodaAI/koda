import { readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { InstallKindSchema } from '@koda/contracts/entities/runtime-access';
import { tableForm } from '../fixtures/agent-validation-table';
import { checkConsent } from './m6-runtimes';
import { headlessScenario } from './headless-scenario';
import { refusal } from './m6-local';

export async function realAcp() {
  const scenario = await headlessScenario();
  try {
    const { client } = await scenario.start(undefined, true);
    await client.vault.setup({ method: 'passphrase', passphrase: 'contract fixture only' });
    const { runtimes } = client;
    const trace = join(await realpath(scenario.dirs.home), 'protocol.log');
    const name = 'Amber';
    const args = [
      '--experimental-strip-types',
      resolve('test/fixtures/m6-acp-peer.ts'),
      trace,
      name,
      'ready',
    ];
    const { value: agent } = await runtimes.addAcpAgent({
      name,
      command: await realpath(process.execPath),
      args,
    });
    const kind = InstallKindSchema.parse('acp:' + agent.id);
    expect(agent).toMatchObject({ trusted: false, args, env: [] });
    await refusal(runtimes.detect({ kind }), 'runtime.blocked_by_policy');
    const { id, reviewHash } = agent;
    expect((await runtimes.trustAcpAgent({ id, reviewHash })).value.trusted).toBe(true);
    expect((await runtimes.detect({ kind })).value).toMatchObject([
      { kind, installed: true, supported: true },
    ]);
    const login = () => runtimes.addLogin({ runtime: kind, isolated: true });
    await refusal(login(), 'runtime.disclosure_required');
    await expect(readFile(trace)).rejects.toMatchObject({ code: 'ENOENT' });
    await runtimes.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 });
    try {
      const { value: credential } = await login();
      expect((await runtimes.probe(credential)).value).toMatchObject({ signedIn: true, models: 2 });
      expect(await runtimes.capabilities(credential)).toMatchObject({
        models: ['first', 'selected'],
        resume: false,
      });
      const rows = await runtimes.list({});
      expect(rows.find((row) => row.kind === kind)?.credentials).toMatchObject([
        { id: credential.credentialId, isolated: true, status: 'ok' },
      ]);
      const { connectionId } = agent;
      const models = await client.providers.models({ connectionId });
      const selected = models.find((m) => m.slug === 'selected');
      if (!selected) throw new Error('Missing negotiated ACP model');
      expect(selected).toMatchObject({ runtime: 'acp', available: true, profileSource: 'runtime' });
      if (!selected.enabled)
        await client.providers.setModelEnabled({ modelId: selected.id, enabled: true });
      const form = tableForm(connectionId, { name, modelId: selected.id });
      const {
        value: { id: agentId },
      } = await client.agents.create({ form });
      const view = await client.guardrails.enforcement({ agentId });
      expect(view).toMatchObject({ agentId, runtime: 'acp', guarantee: 'minimal' });
      await checkConsent(client, view);
      const cycle = ['initialize ' + credential.credentialId, 'probe'];
      expect((await readFile(trace, 'utf8')).trim().split('\n')).toEqual([...cycle, ...cycle]);
    } finally {
      await runtimes.setFlag({ kind: 'acp', enabled: false });
    }
  } finally {
    await scenario.close();
  }
}
