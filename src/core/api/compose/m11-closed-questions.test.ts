import { expect, it } from 'vitest';
import { MessageBlockSchema } from '@koda/contracts/entities/message-blocks';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, desktopFixture, turn } from './m4-fixture';

/** What the transcript keeps of a question that ended without an answer (L06 §5.11.1). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

const form = {
  tool: 'ask_user',
  args: { title: 'Which colour?', fields: [{ id: 'colour', kind: 'text', label: 'Colour' }] },
};
const decision = {
  tool: 'request_decision',
  args: {
    title: 'Go on?',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
  },
};
const secret = {
  tool: 'request_secret',
  args: { name: 'Service', host: 'example.test', purpose: 'Connect' },
};

async function asked(question: { tool: string; args: object }) {
  const t = await desktop();
  const { conversationId } = await t.chat();
  await t.load([
    turn([{ toolCall: { name: question.tool, args: question.args } }]),
    turn([{ text: 'Done' }]),
  ]);
  const { value } = await t.client.sessions.send({
    conversationId,
    text: 'Go',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(value.runId, 'waiting_input');
  const block = () =>
    MessageBlockSchema.parse(
      JSON.parse(
        t.db
          .prepare<[string], string>(
            `select b.value from messages m, json_each(m.blocks) b
              where m.run_id = ? and b.value->>'type' in ('form', 'decision')`,
          )
          .pluck()
          .get(value.runId ?? '') ?? 'null',
      ),
    );
  const open = block();
  if (open?.type !== 'form' && open?.type !== 'decision') throw new Error('nothing was asked');
  expect(open.closedReason).toBeUndefined();
  return { t, conversationId, runId: value.runId, id: open.id, block };
}

it.each([form, decision, secret])(
  'L06 §5.11.1, R5676: $tool says in its block that nobody answered in time',
  async (question) => {
    const { t, runId, block } = await asked(question);
    t.clock.advance(24 * 3_600_000 + 1);
    await t.waitForRun(runId, 'completed');
    await expect.poll(block, POLL).toMatchObject({ closedReason: 'expired' });
  },
  60_000,
);

it('L03 §4.2, R5676: a Secure Form that the person cancels goes on without the secret', async () => {
  const { t, runId, id, block } = await asked(secret);
  await t.client.secrets.cancelRequested({ requestId: id as `sfm_${string}` });
  await t.waitForRun(runId, 'completed');
  expect(block()).toMatchObject({ closedReason: 'cancelled' });
}, 60_000);

it.each([form, secret])(
  'L06 §5.11.1, R5676: a stopped run closes the block of $tool',
  async (question) => {
    const { t, runId, block } = await asked(question);
    await t.client.runs.stop({ runId });
    await expect.poll(block, POLL).toMatchObject({ closedReason: 'cancelled' });
  },
  60_000,
);
