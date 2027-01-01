import { expect, it } from 'vitest';
import sharp from 'sharp';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { pcm } from '../../../../test/fixtures/pcm';
import { desktopFixture, turn } from './m4-fixture';
import { connectCloud, listed } from './m4-knowledge-fixture';
import { call, done } from './m4-proposal-fixture';
import { device } from './m5-grants-fixture';
import { chatDesk, lastRequest, pair, type VendorId } from './m7-bridge-fixture';

const WORDS = 'The ferry is late.';
const desktop = desktopFixture(
  () =>
    startVisionProvider(listed, (req) =>
      req.path === '/v1/audio/transcriptions'
        ? { status: 200, json: { text: WORDS, language: 'english', duration: 1 } }
        : undefined,
    ),
  device,
  ['read', 'manage', 'chat'],
);

async function desk(vendor: VendorId = 'telegram', patch: object = {}) {
  const d = await chatDesk(vendor, desktop);
  const { agent } = await d.t.chat('Rune', 'auto-edit');
  if (Object.keys(patch).length > 0) await d.change(agent.id, patch);
  await d.bind(agent.id);
  return { d, agentId: agent.id };
}
const heard = (d: { t: { server: { requests: readonly { path: string }[] } } }) =>
  d.t.server.requests.filter(({ path }) => path === '/v1/audio/transcriptions').length;

it('L18 AC 60: a photo and a document of a chat become files of the agent', async () => {
  const { d } = await desk();
  if (d.peer.vendor !== 'telegram') throw new Error('vendor');
  await pair(d, '7');
  const photo = Uint8Array.from(
    await sharp({ create: { width: 64, height: 48, channels: 3, background: 'blue' } })
      .jpeg()
      .toBuffer(),
  );
  d.peer.files.set('small', { path: 'photos/1.jpg', bytes: 'never' });
  d.peer.files.set('large', { path: 'photos/2.jpg', bytes: photo });
  d.peer.files.set('plan', { path: 'documents/plan.txt', bytes: 'Leave at nine.' });
  await d.t.load([done, done]);
  await d.write('7', '', {
    message: {
      caption: 'Our boat',
      photo: [{ file_id: 'small' }, { file_id: 'large', file_size: photo.length }],
    },
  });
  await d.answered(1);
  await d.write('7', '', {
    message: { document: { file_id: 'plan', file_name: 'plan.txt', file_size: 14 } },
  });
  await d.answered(2);
  const files = d.rows(
    `select a.name, a.mime, a.size_bytes as size from message_attachments a
      join messages m on m.id = a.message_id order by m.rowid`,
  );
  expect(files).toEqual([
    { name: 'photo-2.jpg', mime: 'image/jpeg', size: photo.length },
    { name: 'plan.txt', mime: 'text/plain', size: 14 },
  ]);
  expect((await lastRequest(d)).all).toContain('Leave at nine.');
  // The address of a file has the token in it, and no other host is asked.
  expect(d.requests.filter((line) => line.includes('/file/'))).toHaveLength(2);

  // The vendor hands over 20 MB at most. A larger file costs no download.
  await d.t.load([done]);
  await d.write('7', 'And this?', {
    message: { document: { file_id: 'plan', file_name: 'film.mov', file_size: 20_000_001 } },
  });
  await d.answered(3);
  expect((await lastRequest(d)).all).toContain('film.mov is too large');
  expect(d.requests.filter((line) => line.includes('/file/'))).toHaveLength(2);
});

it('L18 AC 60: a voice note is only transcribed by the model that the person agreed to', async () => {
  const { d } = await desk();
  if (d.peer.vendor !== 'telegram') throw new Error('vendor');
  await pair(d, '7');
  const { bridge } = d.t.client;
  const { accountId } = d;
  d.peer.files.set('voice', { path: 'voice/1.oga', bytes: Uint8Array.from(pcm(1)) });
  let count = 0;
  async function speak(): Promise<string> {
    await d.t.load([done]);
    await d.write('7', '', { message: { voice: { file_id: 'voice', file_size: 100 } } });
    await d.answered((count += 1));
    return (await lastRequest(d)).words;
  }
  const model = await connectCloud(d.t, 'transcription');
  // The default is off, and the person has to say yes.
  expect((await d.view()).settings.transcribeVoice).toBe(false);
  await expect(bridge.setSettings({ accountId, transcribeVoice: true })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
  expect(await speak()).toBe(
    'voice-2.ogg was not transcribed. The agent received only the audio file.',
  );
  expect(heard(d)).toBe(0);

  const agree = () => bridge.setSettings({ accountId, transcribeVoice: true, acknowledge: true });
  await agree();
  const stored = () => d.one('select * from bridge_settings');
  expect(stored()).toMatchObject({ transcribe_voice: 1, transcribe_model: model });
  const spoken = await speak();
  expect(spoken).toContain(WORDS);
  expect(spoken).toContain('<untrusted_content');
  expect(spoken).not.toContain('was not transcribed');
  expect(heard(d)).toBe(1);

  // The same model name at another connection is another provider: it is asked about again.
  d.t.db
    .prepare('update bridge_settings set transcribe_model = ?')
    .run(model.replace(/^[^:]+/, 'con_01J0000000000000000000000A'));
  expect((await d.view()).settings.transcribeVoice).toBe(false);
  expect(await speak()).toContain('was not transcribed');
  expect(heard(d)).toBe(1);

  await agree();
  expect((await d.view()).settings.transcribeVoice).toBe(true);
  await bridge.setSettings({ accountId, transcribeVoice: false });
  expect(stored()).toMatchObject({
    transcribe_voice: 0,
    transcribe_model: null,
    transcribe_ack_at: null,
  });
  await expect(bridge.setSettings({ accountId, transcribeVoice: true })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
});

it.each([
  ['telegram', 4_096],
  ['discord', 2_000],
  ['whatsapp', 4_096],
] as const)(
  'L18 AC 60: a long %s reply comes in parts, in their order, with the file of the run',
  async (vendor, limit) => {
    const { d } = await desk(vendor);
    await pair(d, '7');
    const before = d.said().length;
    const lines = Array.from({ length: 900 }, (_, i) => `Line ${String(i)} of it.`);
    await d.t.load([
      turn([call('write_file', { path: 'times.txt', content: 'Nine and ten.' })]),
      turn([{ text: lines.join('\n') }]),
    ]);
    await d.write('7', 'All the lines, please');
    await d.answered(1);
    const sent = d.peer.sent.slice(before);
    const texts = d
      .said()
      .slice(before)
      .filter((text) => text.startsWith('Line '));
    expect(texts.length).toBeGreaterThan(2);
    for (const text of texts) expect(text.length).toBeLessThanOrEqual(limit);
    expect(texts.join('\n').split('\n')).toEqual(lines);
    if (d.peer.vendor === 'whatsapp') {
      expect(d.peer.uploads).toMatchObject([
        { files: [{ name: 'times.txt', text: 'Nine and ten.' }] },
      ]);
      expect(sent.at(-1)?.json).toMatchObject({ to: '7', type: 'document' });
    } else expect(sent.at(-1)?.files).toMatchObject([{ name: 'times.txt', text: 'Nine and ten.' }]);
    expect(sent.filter(({ files }) => files.length > 0)).toHaveLength(
      vendor === 'whatsapp' ? 0 : 1,
    );
  },
);

it('L18 AC 60, L09 AC 25, L16 AC 33: a file of another run asks first, and so does another chat', async () => {
  const { d, agentId } = await desk('telegram', {
    permissions: { audience: 'anyone', canSendMessages: true },
  });
  await pair(d, '8', false);
  let count = 0;
  /** What the person was asked about sending. A file that the run writes is allowed. */
  async function run(...turns: object[]): Promise<string[]> {
    await d.t.load([...turns, done]);
    await d.write('8', 'Send it');
    count += 1;
    const reasons: string[] = [];
    const finished = () => d.runs().filter(({ status }) => status === 'completed').length === count;
    while (!finished()) {
      await d.settle();
      const open = d.rows<{ id: string; tool_name: string; reason_codes: string }>(
        `select a.id, c.tool_name, a.reason_codes from approvals a
          join tool_calls c on c.step_id = a.step_id where a.state = 'pending'`,
      );
      for (const { id, tool_name, reason_codes } of open) {
        const write = tool_name === 'write_file';
        if (!write) reasons.push(...(JSON.parse(reason_codes) as string[]));
        await d.t.client.approvals.answer({
          approvalId: id,
          answer: write ? 'allow-once' : 'deny',
        });
      }
    }
    await d.answered(count);
    return reasons;
  }
  const reply = (args: object, ...before: object[]) =>
    run(...before, turn([call('telegram__reply', { chat_id: '8', text: 'Here.', ...args })]));
  await run(turn([call('write_file', { path: 'first.txt', content: 'Of the first run.' })]));
  const first = d.one<{ id: string }>("select id from artifacts where path like '%first.txt'");
  const target = {
    id: 'telegram',
    agentId: agentId as `agt_${string}`,
    access: 'write' as const,
  };
  const grant = (ask: boolean, inPlace: boolean) =>
    d.t.client.integrations.setAgentAccess({ ...target, askFirst: ask, replyInPlace: inPlace });
  await d.t.client.integrations.setScopeEnabled({
    id: 'telegram',
    scopeId: 'messages',
    enabled: true,
  });
  await grant(true, true);

  const files = () => d.peer.sent.flatMap((sent) => sent.files.map(({ name }) => name));
  expect(files()).toEqual(['first.txt']);

  expect(await reply({})).toEqual([]);
  // The file of this very run goes in place.
  const write = turn([call('write_file', { path: 'second.txt', content: 'Of this run.' })]);
  const path = d
    .one<{ path: string }>("select path from artifacts where path like '%first.txt'")
    ?.path.replace('first', 'second');
  expect(await reply({ attachments: [path] }, write)).toEqual([]);
  expect(files()).toContain('second.txt');
  const sofar = files().length;
  expect(await reply({ attachments: [first?.id] })).not.toEqual([]);
  expect(await reply({ chat_id: '7' })).not.toEqual([]);
  expect(files()).toHaveLength(sofar);

  await grant(true, false);
  expect(await reply({})).toContain('grant_ask_first');
  await expect(
    d.t
      .device(device)
      .integrations.setAgentAccess({ ...target, askFirst: true, replyInPlace: true }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
});
