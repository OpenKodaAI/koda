import type { KodaClient } from '@koda/contracts/rpc';

/** The onboarding run of the seed (an `idempotencyKey`, L10 §5.10). */
export const SEED_RUN = '01JM0CK0000000000000SEED01';

/** The starters the seed creates: the three the onboarding screen preselects (L10 §5.10). */
export const SEED_STARTERS = ['lead', 'builder', 'reviewer'] as const;

/**
 * Brings a fresh backend to the same starting state on both legs through public procedures only
 * (L28 §5.4): the onboarding starter team, as a first run creates it. The mock starts empty
 * (`?seed=empty`) and a real Core starts with a fresh data dir, so after this both hold the three
 * starters, the lead set to the `lead` starter and one DM per agent.
 */
export async function seedTeam(client: KodaClient): Promise<void> {
  const starters = await client.onboarding.starterTeam({});
  const chosen = starters
    .filter((starter) => (SEED_STARTERS as readonly string[]).includes(starter.id))
    .map(({ id, name, role }) => ({ id, name, role }));
  const { value: agents } = await client.onboarding.createTeam({
    starters: chosen,
    idempotencyKey: SEED_RUN,
  });
  // Output watchers can still be publishing the first storage measurement as createTeam returns.
  await Promise.all(agents.map(({ id }) => client.agents.storage({ id })));
}

/**
 * The agent a scenario drives: the first listed agent that is not the workspace lead, so archive
 * and delete reach their own rules rather than `agent.is_lead` (L10 §5.11).
 */
export async function drivenAgent(client: KodaClient) {
  const [page, settings] = await Promise.all([client.agents.list({}), client.settings.all({})]);
  const lead = settings.workspace['workspace.leadAgentId'];
  const agent = page.items.find((row) => row.id !== lead);
  if (!agent) throw new Error('the backend has no non-lead agent to drive');
  return client.agents.get({ id: agent.id });
}

/** The model an agent form names in the contract scripts. */
export interface ContractModel {
  providerId: string;
  modelId: string;
}

/** The mock accepts any id it is given; this one is the fixtures' (`services/mock-core`). */
export const MOCK_MODEL: ContractModel = {
  providerId: 'prv_01JM0CK0000000000000000099',
  modelId: 'model-1',
};

/**
 * A real Core accepts only models it holds (L04 §5.9, L10 §5.2): a local Ollama connection to the
 * fake provider server, tested and synced through public procedures (L04 §5.4 enables every
 * model of a local connection). Its single model is the one a form names.
 */
export async function connectFakeModel(
  client: KodaClient,
  baseUrl: string,
): Promise<ContractModel> {
  const conn = await client.providers.addConnection({
    kind: 'local',
    brand: 'ollama',
    name: 'Contract Ollama',
    baseUrl,
  });
  const cred = await client.providers.addCredential({
    connectionId: conn.value.id,
    kind: 'local',
    label: 'Local',
  });
  const tested = await client.providers.test({ credentialId: cred.value.id });
  if (!tested.value.ok) throw new Error(`fake Ollama test failed: ${tested.value.error.code}`);
  await client.providers.syncModels({ connectionId: conn.value.id });
  const [model] = (await client.providers.models({ connectionId: conn.value.id })).filter(
    (m) => m.enabled,
  );
  if (!model) throw new Error('the fake Ollama listed no enabled model');
  return { providerId: conn.value.id, modelId: model.id };
}

/** Read the model and default credential from the in-memory demo or the loopback team fixture. */
export async function connectedLocal(client: KodaClient) {
  const connection = (await client.providers.list({})).find(
    (p) => p.brand === 'ollama' && p.credentials.some((c) => c.isDefault),
  );
  if (!connection) throw new Error('the contract test requires a local credential');
  const [model] = await client.providers.models({ connectionId: connection.id, enabledOnly: true });
  if (!model) throw new Error('the local provider has no enabled model');
  return { connection, model };
}
