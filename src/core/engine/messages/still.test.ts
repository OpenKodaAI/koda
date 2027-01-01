import { describe, expect, it } from 'vitest';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { foldWork } from '@koda/contracts/work-rows';
import type { WriteTx } from '../../db';
import type { EngineLog } from '../log/log';
import { appendMessage } from './append';
import { stillWork } from './still';

type Work = Extract<MessageBlockEntity, { type: 'work' }>;
const row = (n: number, output: string) => ({
  id: `stp_${String(n)}`,
  kind: 'run' as const,
  label: 'shell',
  status: 'done' as const,
  output,
});
const work = (calls: Work['calls']): Work => ({
  type: 'work',
  status: 'running',
  durationSeconds: 7,
  calls,
});

describe('a group in a copy', () => {
  it('L08 AC 17: nothing runs in it, and it points at no picture', () => {
    const frame = `blb_${'a'.repeat(64)}`;
    const block = stillWork(
      work([
        { ...row(1, 'x'), frame },
        { ...row(2, 'y'), status: 'running' },
      ]),
    );
    expect(block).toMatchObject({ status: 'done', durationSeconds: 7 });
    expect(block.calls).toEqual([
      row(1, 'x'),
      { ...row(2, 'tool.state.cancelled'), status: 'failed' },
    ]);
  });

  it('L08 AC 17: 500 long rows fit in the log, and a reader gets all of them', () => {
    const block = work(Array.from({ length: 500 }, (_, n) => row(n, 'o'.repeat(2_000))));
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    const log = {
      append: (_tx: unknown, _session: string, event: (typeof events)[number]) => {
        events.push(event);
        return { seq: events.length };
      },
    } as unknown as EngineLog;
    const author = { kind: 'user' } as const;
    appendMessage(
      log,
      {} as WriteTx,
      'ses_1',
      { messageId: 'msg_1', ord: 1, author, blocks: [{ type: 'text', markdown: 'a' }, block] },
      'system',
    );
    for (const { payload } of events)
      expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(64 * 1024);
    const blocks: MessageBlockEntity[] = [];
    for (const { type, payload } of events) {
      const at = Number(payload['index']);
      const now = blocks[at];
      if (type === 'message.created') blocks.push(...(payload['blocks'] as MessageBlockEntity[]));
      else if (type === 'message.block_closed') blocks[at] = payload['block'] as MessageBlockEntity;
      else if (now) blocks[at] = foldWork(now, payload as never);
    }
    expect(blocks).toEqual([{ type: 'text', markdown: 'a' }, block]);
  });
});
