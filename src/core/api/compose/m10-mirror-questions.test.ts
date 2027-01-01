import { describe, expect, it } from 'vitest';
import type { KodaInputs } from '@koda/contracts/rpc';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';
import { remoteOf } from './m10-remote-fixture';

/** Questions of agents on hosts: shown and answered here, decided there (L24b §3.2, R4902). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;
type Answer = KodaInputs['toolInputs']['answer'];

const HOUR = 3_600_000;
const asks = (name: string, args: object) => ({
  stream: [{ toolCall: { name, args } }],
  finish: 'tool-calls',
  usage: { input: 9, output: 3 },
});
const choice = asks('request_decision', {
  title: 'Which way?',
  options: [
    { id: 'left', label: 'Left' },
    { id: 'right', label: 'Right' },
  ],
});
const form = asks('ask_user', {
  title: 'About you',
  fields: [{ id: 'city', kind: 'text', label: 'City', required: true }],
});

const waiting = async (h: Pair, conversationId: string) =>
  (await h.t.client.needsYou.list({})).items.filter(
    (item) => item.conversationId === conversationId,
  );
const blockOf = (h: Pair, conversationId: string) =>
  h.t.db
    .prepare(
      `select b.value from messages m, json_each(m.blocks) b where m.conversation_id = ?
         and json_extract(b.value, '$.type') in ('form', 'decision')`,
    )
    .pluck()
    .all(conversationId)
    .map((text) => JSON.parse(String(text)) as Record<string, unknown>)[0];
const there = (h: Pair) =>
  h.host.prepare('select state, answered_by as by from agent_inputs').all();
const calls = (h: Pair) => h.linkCalls().filter((path) => path === 'hostlink.inputs.answer').length;

/** A run that waits for the person, as this desktop shows it. */
async function asked(h: Pair, what: object) {
  await h.load([what, said('Thanks')]);
  const conversationId = await h.talk();
  const { runId = '' } = await h.send(conversationId, 'Go');
  await h.until(() => h.run(runId)).toMatchObject({ status: 'waiting_input' });
  await expect.poll(() => blockOf(h, conversationId)).toBeDefined();
  const requestId = String(blockOf(h, conversationId)?.['id']) as Answer['requestId'];
  const answer = (more: Omit<Answer, 'requestId'>) =>
    h.t.client.toolInputs.answer({ requestId, ...more });
  return { conversationId, runId, requestId, answer };
}

// prettier-ignore
describe.skipIf(process.platform === 'win32')('questions of host runs', { timeout: 60_000 }, () => {
  it('a decision of an agent on a host is made at the desktop, and the run goes on', async () => {
    const h = await pair();
    const { conversationId, runId, answer } = await asked(h, choice);
    await expect.poll(() => waiting(h, conversationId)).toMatchObject([{ reason: 'input' }]);
    await answer({ optionId: 'left' });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(there(h)).toEqual([{ state: 'answered', by: 'local-desktop' }]);
    await expect.poll(() => blockOf(h, conversationId)).toMatchObject({ resolvedOptionId: 'left' });
    await expect.poll(() => waiting(h, conversationId)).toEqual([]);
    expect(calls(h)).toBe(1);
  });

  it('a form of an agent on a host takes the answer of a paired device once', async () => {
    const h = await pair();
    const phone = await (await remoteOf(h.t)).device(['read', 'approve']);
    const { runId, requestId, answer } = await asked(h, form);
    await expect(answer({ optionId: 'left' })).rejects.toMatchObject({
      code: 'tool.input_invalid',
    });
    await phone.client.toolInputs.answer({ requestId, values: { city: 'Recife' } });
    // Until the host tells how it went on, the question is still open here.
    await answer({ values: { city: 'Natal' } }).then(
      () => expect.unreachable(),
      (error: { code: string }) =>
        expect(['tool.input_already_answered', 'tool.input_not_pending']).toContain(error.code),
    );
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(there(h)).toMatchObject([{ state: 'answered', by: expect.stringMatching(/^device:/) }]);
  });

  it('without the link the question stays open, and an answer that was lost is the same one', async () => {
    const h = await pair();
    const { runId, answer } = await asked(h, choice);
    await h.away();
    await expect(answer({ optionId: 'left' })).rejects.toMatchObject({ code: 'host.offline' });
    expect(there(h)).toMatchObject([{ state: 'pending' }]);
    expect(h.run(runId)).toMatchObject({ status: 'waiting_input' });
    await h.back();
    const honest = replaced(h, 'inputs', 'answer', async (send, input) => {
      await send(input);
      throw new KodaError('host.offline');
    });
    await expect(answer({ optionId: 'left' })).rejects.toMatchObject({ code: 'host.offline' });
    honest();
    await expect(answer({ optionId: 'right' })).rejects.toMatchObject({
      code: 'tool.input_already_answered',
    });
    await answer({ optionId: 'left' });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(there(h)).toEqual([{ state: 'answered', by: 'local-desktop' }]);
  });

  it('an answer after the time of the host is over does not count', async () => {
    const h = await pair();
    await h.t.client.guardrails.setLimits({ attendedMinutes: 60 });
    const { conversationId, runId, answer } = await asked(h, choice);
    h.p.host.clock.advance(HOUR);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    await expect(answer({ optionId: 'left' })).rejects.toMatchObject({
      code: 'tool.input_not_pending',
    });
    expect(there(h)).toMatchObject([{ state: 'expired' }]);
    await expect.poll(() => waiting(h, conversationId)).toEqual([]);
  });

  it('a host takes no answer for a question that is not of its desktop', async () => {
    const h = await pair();
    const { answer } = await asked(h, choice);
    h.host.prepare('delete from link_runs').run();
    await expect(answer({ optionId: 'left' })).rejects.toMatchObject({
      code: 'tool.input_not_pending',
    });
    expect(there(h)).toMatchObject([{ state: 'pending' }]);
  });
});
