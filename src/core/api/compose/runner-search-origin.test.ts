import { expect, it } from 'vitest';
import { searchFrames } from '../../../../test/fixtures/anthropic-search';
import { fallback, searchFixture } from './runner-search-fixture';

const { input, output, reply, receipt, id } = searchFrames;
const search = (marker: string) =>
  reply([...input(), ...output(id, [{ ...receipt, title: marker }])]);

it('R525 scopes a reused vendor search id to its exact local model step', async ({ signal }) => {
  const h = await searchFixture(signal, true, () => undefined);
  h.server.script(
    'POST',
    '/v1/messages',
    search('AmberOrigin'),
    search('CobaltOrigin'),
    reply([], 0),
  );
  await h.send();
  await h.client.providers.setModelEnabled({ modelId: h.fallbackModelId, enabled: true });
  await h.client.conversations.switchModel({
    id: h.dm.id,
    modelId: h.fallbackModelId,
    providerConnectionId: h.providerConnectionId,
  });
  const b = await h.send();
  expect(b.body.model).toBe(fallback);
  expect(JSON.stringify(b.body.messages).includes('AmberOrigin')).toBe(false);
  const { body } = await h.send();
  expect(body.model).toBe(fallback);
  const calls = h.db
    .prepare(
      "select step_id from tool_calls where tool_name='web_search' and provider_call_id=? and status='done'",
    )
    .pluck()
    .all(id);
  expect(new Set(calls).size).toBe(2);
  const history = JSON.stringify(body.messages);
  expect(history.includes('CobaltOrigin')).toBe(true);
  expect(history.includes('AmberOrigin')).toBe(false);
  expect(history.includes(id)).toBe(false);
});
