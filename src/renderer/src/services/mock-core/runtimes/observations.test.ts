import { expect, it, onTestFinished } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { seededModelId } from '../providers-seed';
import { withRuntimeDetails } from './state';

function start() {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  return core;
}

it('reports an isolated match only for healthy observed logins on the same installation', async () => {
  const {
    client: { runtimes },
    state,
  } = start();
  const {
    value: { credentialId },
  } = await runtimes.addLogin({ runtime: 'claude-cli', isolated: true });
  const read = async () => {
    const row = (await runtimes.list({})).find((r) => r.kind === 'claude-cli');
    if (!row) throw new Error('Expected local Claude CLI');
    return withRuntimeDetails(state, row);
  };
  const isolated = state.providers.credential(credentialId);
  const system = state.providers.credentials.find(
    (c) => c.login?.kind === 'claude-cli' && !c.login.isolated,
  );
  if (!system?.login || !isolated.login) throw new Error('Missing login fixture');
  isolated.status = system.status = 'ok';
  const observation = async () => (await read()).credentials.find((c) => c.id === credentialId);
  expect(await read()).toMatchObject({
    disclosureVersion: 1,
    installable: true,
    loginAvailable: true,
    oneShot: false,
  });
  expect(await observation()).toMatchObject({ isolated: true });
  expect(await observation()).not.toHaveProperty('sameAccountAsSystem');
  system.login.observedAccount = 'fixture-A';
  isolated.login.observedAccount = 'fixture-B';
  expect(await observation()).not.toHaveProperty('sameAccountAsSystem');
  isolated.login.observedAccount = 'fixture-A';
  expect(await observation()).toMatchObject({ sameAccountAsSystem: true });
  expect(JSON.stringify(await read())).not.toContain('fixture-A');
  system.status = 'signed-out';
  expect(await observation()).not.toHaveProperty('sameAccountAsSystem');
});
it('only projects ACP command settings for the local installation', async () => {
  const {
    client: { runtimes },
    state,
  } = start();
  const { value: agent } = await runtimes.addAcpAgent({
    name: 'Local peer',
    command: '/mock/bin/peer',
    args: ['--stdio'],
  });
  const read = async (hostId?: 'hst_local' | 'hst_01JM0CK0000000000000000082') => {
    const row = (await runtimes.list({ hostId })).find((r) => r.kind === 'acp:' + agent.id);
    if (!row) throw new Error('Expected ACP installation');
    return withRuntimeDetails(state, row);
  };
  expect(await read()).toMatchObject({
    acpAgent: agent,
    installable: false,
    loginAvailable: false,
  });
  const remote = await read('hst_01JM0CK0000000000000000082');
  expect(remote).not.toHaveProperty('acpAgent');
  expect(remote.credentials).toEqual([]);
});
it('resolves switched session capabilities without changing the agent default', async () => {
  const {
    client: { runtimes, conversations },
    state,
    sim,
  } = start();
  const agentId = fixtureId('agt', 'nova');
  const id = fixtureId('cnv', 'dm-nova');
  const target = { agentId, sessionId: sim.sessions.log(id).sessionId };
  expect(await runtimes.capabilities(target)).toMatchObject({ steer: 'queue' });
  await runtimes.detect({ kind: 'codex' });
  await runtimes.setFlag({ kind: 'codex', enabled: true, disclosureVersion: 1 });
  const {
    value: { credentialId },
  } = await runtimes.addLogin({ runtime: 'codex', isolated: false });
  const c = state.providers.credential(credentialId);
  c.status = 'ok';
  state.providers.connection(c.connectionId).defaultCredentialId = c.id;
  await runtimes.probe({ credentialId });
  await conversations.switchModel({
    id,
    providerConnectionId: c.connectionId,
    modelId: seededModelId('openai', 'gpt-6-mini'),
  });
  expect(await runtimes.capabilities(target)).toMatchObject({ steer: 'native' });
  expect(await runtimes.capabilities({ agentId })).toMatchObject({ steer: 'queue' });
  const stale = { agentId, sessionId: fixtureId('ses', 'missing') };
  await expect(runtimes.capabilities(stale)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
});
