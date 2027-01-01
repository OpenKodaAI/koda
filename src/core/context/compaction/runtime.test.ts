import { it, expect } from 'vitest';
import { catchUp, runtimeRoot } from './runtime';
import { o200kCount } from '../tokens/tokenizer';
it('L07 AC 30, L07 AC 33: advances the runtime cursor only on start, wraps the other agent and omits whole oldest messages', () => {
  let seen = 1,
    tainted = false;
  const rows = [1, 2, 3, 4, 5].map((seq) => ({
    id: 'm' + seq,
    seq,
    author: seq === 3 ? 'agent' : 'person',
    name: seq === 3 ? 'Ada' : 'Owner',
    text: 'note ' + seq,
    tainted: seq === 3,
    attachments: ['a.txt'],
  }));
  const input = {
    agentId: 'self',
    throughSeq: 4,
    lastSeenSeq: seen,
    rows,
    onStarted: (seq: number, taint: boolean) => {
      seen = seq;
      tainted = taint;
    },
  };
  const turn = catchUp(input);
  expect(turn.preamble.match(/\[(?:Ada|Owner)\]:/g)).toHaveLength(3);
  expect(turn.preamble).toContain('[Ada]: <untrusted_content');
  expect(turn.preamble).toContain('a.txt');
  expect(turn.preamble).not.toContain('note 5');
  expect(seen).toBe(1);
  turn.started();
  expect(seen).toBe(4);
  expect(tainted).toBe(true);
  const long = catchUp({ ...input, rows: rows.map((r) => ({ ...r, text: ' a'.repeat(3990) })) });
  expect(o200kCount(long.preamble)).toBeLessThanOrEqual(8000);
  expect(long.preamble).toContain('earlier messages omitted');
  expect(runtimeRoot('/output/', { instructionSource: 'external', conversationId: 'cnv_a' })).toBe(
    '/output/external/cnv_a/',
  );
});
