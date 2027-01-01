import { expect } from 'vitest';
import { compactionServer } from '../../../../test/fixtures/compaction-server';
import { connectFakeOllama, withoutComputerUse } from '../testing';
import { desktopFixture, POLL } from './m4-fixture';

export async function setup(valid = true, limit = 32000, reply?: (valid: string) => string) {
  const server = await compactionServer(valid, reply);
  const t = await desktopFixture(async () => server)();
  await withoutComputerUse(t.client);
  const { agent, conversationId } = await t.chat();
  const key = { conversationId };
  const { db, client } = t;
  const window = (id: string, size: number) =>
    db
      .prepare("update models set profile_json=json_set(profile_json,'$.maxInput',?) where id=?")
      .run(size, id);
  window(t.model.modelId, limit);
  async function send(text: string, uploadIds: string[] = []) {
    const { value } = await client.sessions.send({ ...key, text, uploadIds, delivery: 'queue' });
    await t.waitForRun(value.runId);
    return value.messageId;
  }
  const usage = () => client.context.usage(key);
  const compact = async () => {
    db.exec('update token_calibration set ratio=1');
    await client.context.compact(key);
    await expect.poll(async () => (await usage()).compacting, POLL).toBe(false);
    return (await client.context.compactions(key)).items[0];
  };
  async function smaller(size: number) {
    const m = await connectFakeOllama(client, server.url, 'Small ' + size);
    window(m.modelId, size);
    db.exec('update token_calibration set ratio=1');
    await client.conversations.switchModel({
      id: conversationId,
      modelId: m.modelId,
      providerConnectionId: m.providerId,
    });
  }
  const last = () =>
    server.requests
      .filter((r) => r.path.endsWith('/chat/completions') && r.body.includes('"stream":true'))
      .at(-1)?.body ?? '';
  /** About what the tool definitions of the last request take. Each milestone adds some. */
  const toolTokens = () => {
    const { tools } = JSON.parse(last()) as { tools: unknown[] };
    return Math.ceil(JSON.stringify(tools).length / 4);
  };
  /** A window with `room` left beside the tool definitions. */
  const resize = (room: number) => window(t.model.modelId, toolTokens() + room);
  const summaries = () =>
    server.requests
      .filter(
        (r) =>
          r.path.endsWith('/chat/completions') && r.body.includes('Summarize the conversation'),
      )
      .map((r) => r.body);
  const ledger = () =>
    db
      .prepare("select id,status from usage_events where purpose='compaction' order by rowid")
      .all() as { id: string; status: string }[];
  return { server, t, agent, key, send, usage, compact, smaller, last, resize, summaries, ledger };
}
