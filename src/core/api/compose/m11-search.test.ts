import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { connectFakeOllama, createInProcessClient, openTestCore } from '../testing';

/** Quick search away from the Core thread (L02 §5.3, L25 §5.1). */
let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

let t: ReturnType<typeof openTestCore>;
let connection: { providerId: string; modelId: string };
beforeEach(async () => {
  t = openTestCore();
  await user().vault.setup({ method: 'passphrase', passphrase: 'a passphrase of a test' });
  connection = await connectFakeOllama(user(), server.url);
});
afterEach(() => t.close());

const user = () => createInProcessClient(t.core, 'local-desktop');

async function addAgent(name: string) {
  const { value } = await user().agents.create({
    form: tableForm(connection.providerId, { modelId: connection.modelId, name }),
  });
  return value;
}

it('L02 §5.3: the Core thread runs no full-text statement for a search', async () => {
  const agent = await addAgent('Quokka');
  const dm = await user().conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const statements: string[] = [];
  t.core.db.observe({
    elapsed: () => 0,
    statement: (sql: string) => void statements.push(sql),
    transaction: () => undefined,
  });
  const { groups } = await user().search.query({ q: 'quokka' });
  await user().search.inConversation({ conversationId: dm.value.id, q: 'quokka' });
  await user().messages.search({ conversationId: dm.value.id, q: 'quokka' });
  expect(groups.flatMap((group) => group.items)[0]).toMatchObject({ entityId: agent.id });
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter((sql) => /\bmatch\b/i.test(sql))).toEqual([]);
});

it('L25 §5.1: a search sees every write that came before it', async () => {
  for (const name of ['Aardvark', 'Beluga', 'Capybara']) {
    const agent = await addAgent(name);
    const { groups } = await user().search.query({ q: name.toLowerCase() });
    expect(groups.flatMap((group) => group.items.map((item) => item.entityId))).toContain(agent.id);
    await user().agents.delete({ id: agent.id, confirmName: name });
    expect((await user().search.query({ q: name.toLowerCase(), scope: 'agents' })).groups).toEqual(
      [],
    );
  }
});

it('L25 §5.1: a search that nobody waits for ends with its signal', async () => {
  const gone = new AbortController();
  gone.abort();
  await expect(user().search.query({ q: 'quokka' }, { signal: gone.signal })).rejects.toThrow();
});
