import { describe, expect, it } from 'vitest';
import { AgentInputIdSchema } from '@koda/contracts/rpc/tools';
import { LEGS, freshTeam, type ContractBackend } from './transport';
import { startTool } from './m3-tool-runs';

const form = {
  name: 'ask_user',
  block: 'form',
  args: {
    title: 'Choose a colour',
    fields: [
      {
        id: 'colour',
        kind: 'radio',
        label: 'Colour',
        required: true,
        options: [
          { value: 'blue', label: 'Blue' },
          { value: 'green', label: 'Green' },
        ],
      },
      { id: 'confirm', kind: 'toggle', label: 'Confirm' },
    ],
  },
  invalid: [
    { values: {} },
    { values: { colour: 'red' } },
    { values: { colour: 'green', confirm: 'yes' } },
    { values: { colour: 'blue', extra: true } },
  ],
  choices: [{ values: { colour: 'blue', confirm: false } }, { values: { colour: 'green' } }],
} as const;
const question = {
  name: 'ask_user',
  block: 'form',
  args: {
    title: 'Which city?',
    fields: [{ id: 'city', kind: 'text', label: 'City', required: true }],
  },
  invalid: [{ values: { city: 10 } }, { values: { city: '' } }],
  choices: [{ values: { city: 'Oslo' } }, { values: { city: 'Berlin' } }],
} as const;
const decision = {
  name: 'request_decision',
  block: 'decision',
  args: {
    title: 'Go on?',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
  },
  invalid: [{ optionId: 'maybe' }],
  choices: [{ optionId: 'yes' }, { optionId: 'no' }],
} as const;

async function ask(
  backend: ContractBackend,
  input: typeof form | typeof question | typeof decision,
) {
  const started = await startTool(backend, input.name, input.args);
  await expect
    .poll(async () => (await started.readRun()).state, { timeout: 15_000 })
    .toBe('waiting_input');
  const card = (await started.blocks()).find((block) => block.type === input.block);
  if (card?.type !== 'decision' && card?.type !== 'form')
    throw new Error('expected the requested card');
  return { ...started, requestId: AgentInputIdSchema.parse(card.id) };
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`agent questions on the ${leg.name} Core`, () => {
    const team = freshTeam(leg.factory);
    it.each([form, question, decision])(
      'L08 AC 15: $name ($args.title) accepts one concurrent answer and resumes once',
      async (input) => {
        const { client, requestId, readRun, blocks } = await ask(team(), input);
        for (const invalid of input.invalid) {
          await expect(client.toolInputs.answer({ requestId, ...invalid })).rejects.toMatchObject({
            code: 'tool.input_invalid',
          });
        }
        expect((await readRun()).state).toBe('waiting_input');
        const results = await Promise.allSettled(
          input.choices.map((choice) => client.toolInputs.answer({ requestId, ...choice })),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toMatchObject([
          { value: { value: { ok: true } } },
        ]);
        expect(results.filter((result) => result.status === 'rejected')).toMatchObject([
          { reason: { code: 'tool.input_already_answered' } },
        ]);
        await expect
          .poll(async () => (await readRun()).state, { timeout: 15_000 })
          .toBe('completed');
        const visible = await blocks();
        const winner = input.choices[results.findIndex((result) => result.status === 'fulfilled')];
        if (!winner) throw new Error('expected a winning answer');
        const state =
          'optionId' in winner ? { resolvedOptionId: winner.optionId } : { submitted: true };
        expect(visible.filter((block) => block.type === input.block)).toMatchObject([
          { id: requestId, ...state },
        ]);
        expect(
          visible.filter((block) => block.type === 'text' && block.markdown === 'Acknowledged.'),
        ).toHaveLength(1);
      },
    );

    it.each(['title', 'submit_label'])(
      'L08 §5.10: reject a credential question in %s before showing the card',
      async (field) => {
        const { client, readRun, blocks } = await startTool(team(), question.name, {
          ...question.args,
          [field]: 'Please enter a password',
        });
        await expect
          .poll(async () => (await readRun()).state, { timeout: 15_000 })
          .toBe('completed');
        const call = (await readRun()).steps.find((step) => step.kind === 'tool');
        if (!call) throw new Error('expected the failed tool call');
        expect(call).toMatchObject({ status: 'failed', errorCode: 'tool.use_request_secret' });
        expect(await client.toolCalls.get({ stepId: call.id })).toMatchObject({
          status: 'failed',
          errorCode: 'tool.use_request_secret',
        });
        expect((await blocks()).some((block) => block.type === 'form')).toBe(false);
      },
    );

    it('L06 §4.3: force-archiving closes pending input and cancels the queue', async () => {
      const { client, readRun, requestId } = await ask(team(), decision);
      const id = (await readRun()).conversationId;
      const { value: queued } = await client.sessions.send({
        conversationId: id,
        text: 'queued',
        uploadIds: [],
        delivery: 'queue',
      });
      expect(queued.disposition).toBe('queued');
      const busy = { code: 'conversation.busy' };
      await expect(client.conversations.archive({ id })).rejects.toMatchObject(busy);
      await expect(client.conversations.delete({ id })).rejects.toMatchObject(busy);
      expect((await client.conversations.get({ id })).runs).toHaveLength(2);
      expect((await client.conversations.archive({ id, force: true })).value.status).toBe(
        'archived',
      );
      expect((await readRun()).state).toBe('cancelled');
      expect(await client.runs.get({ id: queued.runId })).toMatchObject({
        state: 'cancelled',
        startedAt: null,
        stepsCount: 0,
      });
      expect((await client.conversations.get({ id })).runs).toEqual([]);
      await expect(client.toolInputs.answer({ requestId, optionId: 'yes' })).rejects.toMatchObject({
        code: 'tool.input_not_pending',
      });
    });

    it('L08 §3.2: stopping an open question closes it without recording an answer', async () => {
      const { client, requestId, runId, readRun, blocks } = await ask(team(), decision);
      await client.runs.stop({ runId });
      await expect.poll(async () => (await readRun()).state, { timeout: 15_000 }).toBe('cancelled');
      // Its card says so and offers nothing more (L06 §5.11.1).
      await expect
        .poll(async () => (await blocks()).find((block) => block.type === 'decision'))
        .toMatchObject({ id: requestId, closedReason: 'cancelled' });
      await expect(client.toolInputs.answer({ requestId, optionId: 'yes' })).rejects.toMatchObject({
        code: 'tool.input_not_pending',
      });
    });
  });
}
