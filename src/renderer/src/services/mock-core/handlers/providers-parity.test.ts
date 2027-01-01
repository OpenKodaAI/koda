import { describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createMockCore } from '..';
import { seededConnectionId } from '../providers-seed';

/**
 * The mock Core mirrors the real Core after the M2 adversarial fixes (L04 §4.1, §5.4, §5.8,
 * §5.9, §2.6; L10 §5.10). The cases both legs share are in `test/contract/providers-rules`;
 * these cover what the contract suite cannot script on the real leg.
 */

const core = (search = 'live=off&seed=empty') =>
  createMockCore({ params: new URLSearchParams(search) });

async function typedKey(client: KodaClient, key: string) {
  const form = await client.secrets.createForm({
    purposeKey: 'providers.add_key',
    fields: [{ name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' }],
    target: { kind: 'provider-credential' },
  });
  await client.secrets.submitRequested({ requestId: form.value.requestId, value: key });
  return form.value.requestId;
}

const credentialOf = async (client: KodaClient, connectionId: string, id: string) =>
  (await client.providers.list({}))
    .find((row) => row.id === connectionId)
    ?.credentials.find((row) => row.id === id);

describe('mock parity with the real Core after the M2 fixes', () => {
  it('a transient failure leaves an untested key untested (L04 §4.2)', async () => {
    const { client } = core();
    const openai = seededConnectionId('openai');
    const saved = await client.providers.addCredential({
      connectionId: openai,
      kind: 'api-key',
      label: 'Slow',
      secretFormId: await typedKey(client, 'sk-proj-timeout-0123456789abcdef'),
    });
    expect((await credentialOf(client, openai, saved.value.id))?.status).toBe('untested');
    const tested = await client.providers.test({ credentialId: saved.value.id });
    expect(tested.value).toMatchObject({ ok: false, error: { code: 'provider.timeout' } });
    expect(await credentialOf(client, openai, saved.value.id)).toMatchObject({
      status: 'untested',
      lastError: 'provider.timeout',
    });
  });

  it('a sync before the key does not use up the first connect (L04 §5.4 step 4)', async () => {
    const { client } = core();
    const openai = seededConnectionId('openai');
    await client.providers.syncModels({ connectionId: openai });
    const listed = await client.providers.models({ connectionId: openai });
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((row) => !row.enabled)).toBe(true);
    await client.providers.addCredential({
      connectionId: openai,
      kind: 'api-key',
      label: 'Work',
      secretFormId: await typedKey(client, 'sk-proj-good-0123456789abcdef'),
    });
    const after = await client.providers.models({ connectionId: openai, enabledOnly: true });
    expect(after.length).toBeGreaterThan(0);
    expect((await client.providers.defaults({})).chat).not.toBeNull();
  });

  it('R99: enabling a model on a connected connection fills unset chat and coding', async () => {
    const { client } = core();
    const openrouter = seededConnectionId('openrouter');
    await client.providers.addCredential({
      connectionId: openrouter,
      kind: 'api-key',
      label: 'Main',
      secretFormId: await typedKey(client, 'sk-or-v1-good-0123456789abcdef'),
    });
    // OpenRouter enables nothing on its first connect: the defaults wait for the user's pick.
    expect((await client.providers.defaults({})).chat).toBeNull();
    const [model] = await client.providers.models({ connectionId: openrouter });
    if (!model) throw new Error('nothing listed');
    await client.providers.setModelEnabled({ modelId: model.id, enabled: true });
    expect(await client.providers.defaults({})).toMatchObject({
      chat: model.id,
      coding: model.id,
    });
  });

  it('a disabled fast or title default becomes null (L04 §5.8)', async () => {
    const { client } = core('live=off');
    const defaults = await client.providers.defaults({});
    if (!defaults.fast) throw new Error('the demo seed sets fast');
    await client.providers.setModelEnabled({ modelId: defaults.fast, enabled: false });
    expect((await client.providers.defaults({})).fast).toBeNull();
  });

  it('the starter team gets the default chat model with modelStatus ok (L10 AC 21)', async () => {
    const { client } = core();
    await client.providers.addCredential({
      connectionId: seededConnectionId('anthropic'),
      kind: 'api-key',
      label: 'Work',
      secretFormId: await typedKey(client, 'sk-ant-good-0123456789abcdef'),
    });
    const chat = (await client.providers.defaults({})).chat;
    expect(chat).not.toBeNull();
    const created = await client.onboarding.createTeam({
      starters: [{ id: 'lead', name: 'Lead', role: 'Coordinator' }],
      idempotencyKey: '01JM0CK0000000000000PARITY',
    });
    expect(created.value[0]).toMatchObject({ modelId: chat, modelStatus: 'ok' });
  });

  it('Claude caches explicitly with 5m only; OpenAI caches automatically (L04 §2.6)', async () => {
    const { client } = core('live=off');
    const [claude] = await client.providers.models({
      connectionId: seededConnectionId('anthropic'),
    });
    const [gpt] = await client.providers.models({ connectionId: seededConnectionId('openai') });
    if (!claude || !gpt) throw new Error('demo models missing');
    expect(await client.providers.profile({ modelId: claude.id })).toMatchObject({
      promptCaching: 'explicit',
      cacheTtls: ['5m'],
    });
    expect(await client.providers.profile({ modelId: gpt.id })).toMatchObject({
      promptCaching: 'automatic',
      cacheTtls: [],
    });
  });
});
