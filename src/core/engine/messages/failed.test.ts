import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { TransitionFacts } from '../runs/ports';
import { createSessionsService } from '../runs/service';
import { engineHarness, type EngineHarness } from '../runs/testing';

let h: EngineHarness;
let agentId: string;
let conversationId: string;
let service: ReturnType<typeof createSessionsService>;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
});
afterEach(() => h.close());

interface Answer {
  status: string;
  text: string;
  blocks: Record<string, unknown>[];
}
const answers = (runId: string): Answer[] =>
  (
    h.db.conn
      .prepare(
        "select status, text, blocks from messages where run_id = ? and author_kind = 'agent' order by ord",
      )
      .all(runId) as (Omit<Answer, 'blocks'> & { blocks: string })[]
  ).map((row) => ({ ...row, blocks: JSON.parse(row.blocks) as Answer['blocks'] }));

const errorsOf = (runId: string) =>
  answers(runId).flatMap(({ blocks }) => blocks.filter(({ type }) => type === 'error'));

const start = (partial?: string) => {
  const { runId } = h.send(conversationId, 'question');
  const messageId =
    partial === undefined ? undefined : h.core.writer.startAgentMessage(runId, agentId);
  if (messageId && partial) h.core.writer.delta(messageId, 'text', partial);
  return { runId, messageId };
};
const fail = (runId: string, facts: TransitionFacts) =>
  h.core.transitions.apply(runId, 'error', 'system', facts);

describe('the error block of a failed run (L06 §5.11, R5730)', () => {
  it('stands once, after the partial text, with the code and the parameters', () => {
    const { runId } = start('half an answer');
    fail(runId, { errorCode: 'provider.timeout', errorParams: { provider: 'OpenAI' } });
    expect(answers(runId)).toEqual([
      {
        status: 'failed',
        text: 'half an answer',
        blocks: [
          { type: 'text', markdown: 'half an answer' },
          {
            type: 'error',
            title: '',
            detail: '',
            retryable: true,
            code: 'provider.timeout',
            message: { key: 'provider.timeout', params: { provider: 'OpenAI' } },
          },
        ],
      },
    ]);
  });

  it('makes an answer for a run that failed before it had one', () => {
    const { runId } = start();
    fail(runId, { errorCode: 'provider.auth_failed' });
    expect(answers(runId)).toMatchObject([{ status: 'failed', text: '' }]);
    expect(errorsOf(runId)).toMatchObject([{ code: 'provider.auth_failed' }]);
  });

  it('is written with the end of the run or not at all', () => {
    const { runId } = start('half');
    expect(() =>
      h.db.write((tx) => {
        h.core.transitions.apply(runId, 'error', 'system', { errorCode: 'provider.timeout' }, tx);
        throw new Error('crash');
      }),
    ).toThrow('crash');
    expect(h.run(runId)['status']).toBe('running');
    expect(errorsOf(runId)).toEqual([]);
  });

  it('offers no second try when the database cannot be written (§6.3)', () => {
    const { runId } = start('half');
    fail(runId, { errorCode: 'db.write_failed' });
    expect(errorsOf(runId)).toMatchObject([{ code: 'db.write_failed', retryable: false }]);
  });

  it('a retry has a block of its own only when it fails too', async () => {
    const first = start('half');
    fail(first.runId, { errorCode: 'provider.timeout' });
    const { value } = await service.retry({ runId: first.runId }, 'local-desktop');
    const again = value.runId;
    h.core.scheduler.pass();
    expect(errorsOf(again)).toEqual([]);
    fail(again, { errorCode: 'provider.overloaded' });
    expect(answers(first.runId)).toMatchObject([{ status: 'superseded' }]);
    expect(errorsOf(first.runId)).toHaveLength(1);
    expect(errorsOf(again)).toMatchObject([{ code: 'provider.overloaded' }]);
  });

  it('a stop writes none', () => {
    const { runId } = start('half');
    h.core.transitions.apply(runId, 'stop', 'local-desktop');
    expect(h.run(runId)['status']).toBe('cancelled');
    expect(errorsOf(runId)).toEqual([]);
  });

  it('is no text: search, preview and export read nothing from it', () => {
    const { runId } = start('half');
    fail(runId, { errorCode: 'provider.timeout' });
    const preview = h.db.conn
      .prepare('select preview from conversations where id = ?')
      .pluck()
      .get(conversationId);
    expect(String(preview)).not.toContain('provider.');
    expect(answers(runId)[0]?.text).toBe('half');
  });
});
