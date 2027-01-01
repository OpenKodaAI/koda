import { it, expect } from 'vitest';
import { desktop, connect, device, vision } from '../../../../test/fixtures/attachment-provider';
import { pdf } from '../../../../test/fixtures/pdf';
import { digest, turn, upload, type Desktop } from './m4-fixture';

function state(t: Desktop, runId: string) {
  return t.db
    .prepare(
      'select state from session_taint where session_id=(select session_id from runs where id=?)',
    )
    .pluck()
    .get(runId);
}
const answered = turn([{ text: 'Received.' }]);

it('L14 §5.4 and L09 §5.15: replay the same exposed attachment on a native PDF model, revoke access on deletion', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  const { connectionId } = await connect(t);
  const modelId = connectionId + ':' + vision;
  await t.client.providers.setModelEnabled({ modelId, enabled: true });
  const original = pdf(2);
  const file = await upload(t.client, 'example.pdf', original);
  const send = async (text: string, uploadIds: string[] = []) => {
    const { value } = await t.client.sessions.send({
      conversationId,
      text,
      uploadIds,
      delivery: 'queue',
    });
    await t.waitForRun(value.runId);
    return value;
  };
  const { blobId } = file;
  const source = { blobId, offset: 0, length: original.length };
  await t.load([answered]);
  const first = await send('Describe this document', [file.uploadId]);
  const degraded = JSON.stringify((await t.calls())[0]?.['prompt']);
  expect(degraded).toContain('Example page 2');
  expect(degraded).not.toContain('"mediaType":"application/pdf"');
  expect(state(t, first.runId)).toBe('exposed');
  expect(Buffer.from((await t.device(device).blobs.read(source)).bytes, 'base64')).toEqual(
    original,
  );
  const args = { message_id: first.messageId, ord: 0, pages: '2' };
  await t.load([turn([{ toolCall: { name: 'read_attachment', args } }]), answered]);
  const second = await send('Read page two');
  expect(state(t, second.runId)).toBe('exposed');
  expect(
    t.db
      .prepare("select status from tool_calls where tool_name='read_attachment' and run_id=?")
      .pluck()
      .get(second.runId),
  ).toBe('done');
  const read = JSON.stringify((await t.calls()).at(-1)?.['prompt']);
  expect(read.match(/Example page 2/g)).toHaveLength(2);
  const switched = await t.client.conversations.switchModel({
    id: conversationId,
    modelId,
    providerConnectionId: connectionId,
  });
  expect(switched.value.handoff).toBe(false);
  await t.restart();
  await t.load([answered], connectionId);
  const replay = await send('Revisit the original file');
  expect(state(t, replay.runId)).toBe('exposed');
  const native = JSON.stringify((await t.calls(connectionId)).at(-1)?.['prompt']);
  expect(native.match(/"mediaType":"application\/pdf"/g)).toHaveLength(1);
  expect(native).toContain('example.pdf');
  expect(native).not.toContain('"type":"Buffer"');
  expect(native).toContain('"bytes":' + original.length);
  expect(native).toContain(digest(original));
  expect(Buffer.from((await t.client.blobs.read(source)).bytes, 'base64')).toEqual(original);
  expect(await t.client.blobs.url({ blobId })).toMatchObject({ url: expect.any(String) });
  await t.client.messages.delete({ messageId: first.messageId });
  expect(
    t.db
      .prepare("select owner_id from blob_refs where owner_kind='attachment' and blob_id=?")
      .all(blobId),
  ).toEqual([]);
  await expect(t.client.blobs.url({ blobId })).rejects.toMatchObject({ code: 'blob.forbidden' });
  await expect(t.device(device).blobs.read(source)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await t.load([answered], connectionId);
  await send('Continue without the file');
  expect(JSON.stringify((await t.calls(connectionId)).at(-1)?.['prompt'])).not.toContain(
    '"mediaType":"application/pdf"',
  );
});
it('L09 §5.15: a plain upload by itself requires review before agent notes and skills become active', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat('Polar', 'auto-edit');
  const file = await upload(t.client, 'notes.txt', Buffer.from('The apple orchard opens at noon.'));
  const memory = { kind: 'fact', title: 'Apple orchard', content: 'Opens at noon.' };
  const skill = {
    name: 'orchard-review',
    title: 'Orchard review',
    description: 'Review orchard hours on walks.',
    scope: 'agent',
    instructions: 'Visit the orchard after noon.',
  };
  await t.load([
    turn([{ toolCall: { name: 'remember', args: memory } }]),
    {
      when: { toolResultFor: 'remember' },
      ...turn([{ toolCall: { name: 'create_skill', args: skill } }]),
    },
    { when: { toolResultFor: 'create_skill' }, ...answered },
  ]);
  const sent = await t.client.sessions.send({
    conversationId,
    text: 'Save the guide.',
    uploadIds: [file.uploadId],
    delivery: 'queue',
  });
  await t.waitForRun(sent.value.runId);
  const { items } = await t.client.approvals.list({ state: 'pending' });
  expect(items.map((item) => item.toolName).sort()).toEqual(['create_skill', 'remember']);
  for (const entry of items) expect(entry.reasonCodes).toContain('tainted_persistent');
  const agentId = agent.id;
  const notes = async () => (await t.client.memory.list({ agentId, scope: 'agent' })).items;
  const available = async () =>
    (await t.client.skills.effective({ agentId }))
      .filter((s) => s.available)
      .map((s) => s.skill.name);
  expect(await notes()).toEqual([]);
  expect(await available()).not.toContain(skill.name);
  await t.restart();
  for (const card of items) {
    await t.client.approvals.answer({
      approvalId: card.id,
      answer: card.toolName === 'remember' ? 'allow-once' : 'deny',
    });
  }
  expect(await notes()).toMatchObject([
    { title: memory.title, content: memory.content, status: 'active' },
  ]);
  expect(await available()).not.toContain(skill.name);
});
