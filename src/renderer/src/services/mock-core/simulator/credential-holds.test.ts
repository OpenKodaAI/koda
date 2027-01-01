import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { seededConnectionId, seededModelId } from '../providers-seed';
import { MockScripts } from './scripted-model';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function fixture() {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  const { client, state } = core;
  const providerId = seededConnectionId('ollama');
  const agent = state.agent(fixtureId('agt', 'nova'));
  const primary = state.providers.connection(providerId).defaultCredentialId;
  if (!primary) throw new Error('missing local credential');
  const pinned = (
    await client.providers.addCredential({
      connectionId: providerId,
      kind: 'local',
      label: 'Local pin',
    })
  ).value;
  state.putAgent({
    ...agent,
    providerId,
    modelId: seededModelId('ollama', 'qwen3-coder:32b'),
    credentialId: pinned.id,
  });
  // The normal web target keeps the test RPC disabled. Inject the same player locally.
  const scripts = new MockScripts();
  Object.assign(state, { scripts });
  scripts.load(providerId, {
    turns: [
      { error: { kind: 'auth' } },
      { stream: [{ text: 'Recovered' }], usage: { input: 5, output: 2 } },
    ],
  });
  const conversationId = fixtureId('cnv', 'dm-nova');
  const input = { conversationId, text: 'check', uploadIds: [], delivery: 'queue' as const };
  const runId = (await client.sessions.send(input)).value.runId;
  await vi.advanceTimersByTimeAsync(50);
  const row = () => client.runs.get({ id: runId });
  const test = async (credentialId: string) => {
    const result = (await client.providers.test({ credentialId })).value;
    await vi.advanceTimersByTimeAsync(50);
    return result.ok;
  };
  const calls = () => scripts.calls(providerId).length;
  return {
    client,
    state,
    runId,
    primary,
    pinned: state.providers.credential(pinned.id),
    row,
    test,
    calls,
    input,
  };
}

describe('credential holds on the scripted model (L04 AC 27, L30 §5.2)', () => {
  it('holds the selected credential, ignores failed and unrelated checks and resumes exactly once', async () => {
    const h = await fixture();
    expect(await h.row()).toMatchObject({ state: 'held', holdReason: 'credentials' });
    expect(h.pinned).toMatchObject({ status: 'error', lastError: 'provider.auth_failed' });
    expect(h.state.providers.credential(h.primary).status).toBe('ok');
    expect(await h.test(h.primary)).toBe(true);
    h.pinned.outcome = 'auth';
    expect(await h.test(h.pinned.id)).toBe(false);
    expect((await h.row()).state).toBe('held');
    expect(h.calls()).toBe(1);
    h.pinned.outcome = 'ok';
    expect(await h.test(h.pinned.id)).toBe(true);
    expect(await h.test(h.pinned.id)).toBe(true);
    expect(await h.row()).toMatchObject({
      state: 'completed',
      holdReason: null,
      steps: [{ status: 'failed', errorCode: 'provider.auth_failed' }, { status: 'done' }],
    });
    expect(h.calls()).toBe(2);
  });

  it('does not replay a stopped run or consume a new turn while the credential is still rejected', async () => {
    const h = await fixture();
    await h.client.runs.stop({ runId: h.runId });
    const next = (await h.client.sessions.send(h.input)).value.runId;
    await vi.advanceTimersByTimeAsync(50);
    expect(await h.client.runs.get({ id: next })).toMatchObject({
      state: 'held',
      holdReason: 'credentials',
    });
    expect(h.calls()).toBe(1);
    expect(await h.test(h.pinned.id)).toBe(true);
    expect((await h.row()).state).toBe('cancelled');
    expect((await h.client.runs.get({ id: next })).state).toBe('completed');
    expect(h.calls()).toBe(2);
  });

  it('waits for manual resume when the credential recovers under the kill switch', async () => {
    const h = await fixture();
    await h.client.guardrails.engageKillSwitch({});
    expect(await h.test(h.pinned.id)).toBe(true);
    await h.client.guardrails.releaseKillSwitch({ confirm: true });
    expect((await h.row()).state).toBe('paused');
    expect(h.calls()).toBe(1);
    await h.client.runs.resume({ runId: h.runId });
    await vi.advanceTimersByTimeAsync(50);
    expect((await h.row()).state).toBe('completed');
    expect(h.calls()).toBe(2);
  });
});
