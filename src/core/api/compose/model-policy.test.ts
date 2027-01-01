import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import type { KodaClient } from '@koda/contracts/rpc';
import { refusedHere } from '../../../../test/fixtures/parked-call';
import {
  OPENAI_LIST,
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeRoute,
} from '../../../../test/fake-provider-http';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  testKeyWrapper,
} from '../testing';

/**
 * model-policy over the composed Core (M2 breakdown §2.5): the real `policyDirectoryOf` over the
 * providers directory, driven through public procedures against the fake provider server. The
 * module's unit tests use a fake directory; these cases prove the same ACs hold in the wiring.
 */

const KEY = 'sk-proj-POLICYWIRING-0123456789abcdefWXYZ';

/** OpenAI's list with two current slugs of the bundled catalogue; `gpt-5.5` is a flagship. */
const KNOWN_OPENAI: FakeRoute = (r) =>
  r.method === 'GET' && r.path.split('?')[0] === '/v1/models'
    ? {
        status: 200,
        json: {
          ...OPENAI_LIST,
          data: ['gpt-5.5', 'gpt-5.4-mini'].map((id) => ({
            id,
            object: 'model',
            created: 0,
            owned_by: 'openai',
          })),
        },
      }
    : undefined;

/** A custom endpoint under `/later/v1` whose `/models` answers 503 while `laterDown` is set. */
let laterDown = false;
const LATER: FakeRoute = (r) =>
  r.method === 'GET' && r.path.split('?')[0] === '/later/v1/models'
    ? laterDown
      ? { status: 503, json: { error: 'down' } }
      : { status: 200, json: OPENAI_LIST }
    : undefined;

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([KNOWN_OPENAI, LATER, ...defaultRoutes]);
});
afterAll(() => server.close());

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
  laterDown = false;
});

const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';

function open() {
  t = openTestCore({}, undefined, {
    ports: {
      hostBridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
      keyWrapper: testKeyWrapper(),
      network: { testProviderBase: server.url },
    },
    // A paired device with every scope: what it may do is the procedures' access rules alone.
    guards: { scopes: { scopesOf: () => ['read', 'chat', 'manage'] } },
  });
  return createInProcessClient(t.core);
}

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error).code;
  }
}

async function keyForm(client: KodaClient): Promise<string> {
  const form = await client.secrets.createForm({
    purposeKey: 'providers.add.title',
    fields: [{ name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' }],
    target: { kind: 'provider-credential' },
  });
  await client.secrets.submitRequested({ requestId: form.value.requestId, value: KEY });
  return form.value.requestId;
}

/** Connects the seeded OpenAI row with a key; its first sync enables both listed models. */
async function connectOpenAi(client: KodaClient): Promise<string> {
  const openai = (await client.providers.list({})).find((p) => p.brand === 'openai');
  if (!openai) throw new Error('brand rows not seeded');
  const cred = (
    await client.providers.addCredential({
      connectionId: openai.id,
      kind: 'api-key',
      label: 'Work',
      secretFormId: await keyForm(client),
    })
  ).value;
  expect((await client.providers.test({ credentialId: cred.id })).value).toMatchObject({
    ok: true,
  });
  await client.providers.syncModels({ connectionId: openai.id });
  return openai.id;
}

describe('model-policy over the composed Core (L04 §5.8)', () => {
  it('L04 AC 22: removing the connection of the chat default re-resolves chat to the first flagship of another connected connection', async () => {
    const client = open();
    await client.vault.setup({ method: 'passphrase', passphrase: 'policy wiring pass phrase' });
    const ollama = await connectFakeOllama(client, server.url);
    // The first connected connection sets `chat` and `coding` (R99).
    await expect.poll(async () => (await client.providers.defaults({})).chat).toBe(ollama.modelId);
    const openai = await connectOpenAi(client);
    expect((await client.providers.defaults({})).chat).toBe(ollama.modelId);

    await client.providers.removeConnection({ id: ollama.providerId, force: true });

    const after = await client.providers.defaults({});
    expect(after.chat).toBe(`${openai}:gpt-5.5`);
    expect(after.coding).toBe(`${openai}:gpt-5.5`);
  }, 60_000);

  it('R99: a connection whose first sync enabled nothing fills the unset chat and coding defaults when the user enables a model', async () => {
    const client = open();
    const conn = (
      await client.providers.addConnection({
        kind: 'custom',
        name: 'Custom',
        baseUrl: `${server.url}/later/v1`,
      })
    ).value;
    const cred = (
      await client.providers.addCredential({ connectionId: conn.id, kind: 'none', label: 'Open' })
    ).value;
    expect((await client.providers.test({ credentialId: cred.id })).value).toMatchObject({
      ok: true,
    });
    // Not in the catalogue: the first sync enables nothing, so nothing sets the defaults.
    await client.providers.syncModels({ connectionId: conn.id });
    expect(await client.providers.models({ connectionId: conn.id, enabledOnly: true })).toEqual([]);
    expect((await client.providers.defaults({})).chat).toBeNull();

    const [first] = await client.providers.models({ connectionId: conn.id });
    if (!first) throw new Error('nothing listed');
    await client.providers.setModelEnabled({ modelId: first.id, enabled: true });

    const after = await client.providers.defaults({});
    expect(after.chat).toBe(first.id);
    expect(after.coding).toBe(first.id);
  });

  it('R99: a connection first synced before its test passed fills the unset defaults when a test passes', async () => {
    const client = open();
    laterDown = true;
    const conn = (
      await client.providers.addConnection({
        kind: 'custom',
        name: 'Custom',
        baseUrl: `${server.url}/later/v1`,
      })
    ).value;
    const cred = (
      await client.providers.addCredential({ connectionId: conn.id, kind: 'none', label: 'Open' })
    ).value;
    // The system test after the save fails while the endpoint is down.
    await expect
      .poll(async () => {
        const listed = (await client.providers.list({})).find((p) => p.id === conn.id);
        return listed?.credentials.find((c) => c.id === cred.id)?.lastTestedAt;
      })
      .toBeDefined();
    laterDown = false;
    await client.providers.syncModels({ connectionId: conn.id });
    const [first] = await client.providers.models({ connectionId: conn.id });
    if (!first) throw new Error('nothing listed');
    await client.providers.setModelEnabled({ modelId: first.id, enabled: true });
    expect((await client.providers.list({})).find((p) => p.id === conn.id)?.status).not.toBe(
      'connected',
    );
    expect((await client.providers.defaults({})).chat).toBeNull();

    expect((await client.providers.test({ credentialId: cred.id })).value).toMatchObject({
      ok: true,
    });

    const after = await client.providers.defaults({});
    expect(after.chat).toBe(first.id);
    expect(after.coding).toBe(first.id);
  });

  it('L04 §7: a device cannot move a model-less agent, which runs on the local chat default, to a billed provider without approval', async () => {
    const client = open();
    await client.vault.setup({ method: 'passphrase', passphrase: 'policy wiring pass phrase' });
    // Onboarding "later": the starter has no model (L10 AC 21).
    const [agent] = (
      await client.onboarding.createTeam({
        starters: [{ id: 'lead', name: 'Nova', role: 'Lead' }],
        idempotencyKey: '01JF0000000000000000000AAD',
      })
    ).value;
    if (!agent) throw new Error('no agent');
    expect(agent.modelId).toBeNull();
    const ollama = await connectFakeOllama(client, server.url);
    const openai = await connectOpenAi(client);
    expect((await client.providers.defaults({})).chat).toBe(ollama.modelId);

    const phone = createInProcessClient(t?.core ?? fail(), DEVICE);
    const billed = { providerId: openai, modelId: `${openai}:gpt-5.5` } as const;
    await refusedHere(
      client,
      'agents.update',
      phone.agents.update({ id: agent.id, rev: agent.rev, patch: billed }),
    );
    expect((await client.agents.get({ id: agent.id })).modelId).toBeNull();
    // On the connection it would run on anyway, the change applies at once.
    const local = { providerId: ollama.providerId, modelId: ollama.modelId } as const;
    expect(await code(phone.agents.update({ id: agent.id, rev: agent.rev, patch: local }))).toBe(
      'ok',
    );
  }, 60_000);
});

function fail(): never {
  throw new Error('no core');
}
