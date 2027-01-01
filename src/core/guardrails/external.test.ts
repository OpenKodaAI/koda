import { it, expect } from 'vitest';
import { replyInPlace, externalAccess, bridgeKey, deliverMessage } from './external';
const reply = {
  accountId: 'acc_1',
  target: 'thread',
  replyTool: true,
  urls: ['https://example.test/a'],
  attachments: ['file'],
  delivery: {
    accountId: 'acc_1',
    target: 'thread',
    sender: 'author',
    urls: ['https://example.test/a'],
  },
  createdByRun: ['file'],
  runCount: 9,
  hourCount: 59,
};
it('L09 AC 25 and L16 AC 33 only trust replies with exact provenance inside both limits', () => {
  expect(replyInPlace(reply)).toBe(true);
  expect(replyInPlace({ ...reply, target: 'author' })).toBe(true);
  for (const diff of [
    { accountId: 'acc_2' },
    { replyTool: false },
    { target: 'elsewhere' },
    { urls: ['https://example.test/b'] },
    { attachments: ['other'] },
    { runCount: 10 },
    { hourCount: 60 },
  ]) {
    expect(replyInPlace({ ...reply, ...diff })).toBe(false);
  }
});
const request = {
  audience: 'anyone',
  runtime: 'native',
  targetKey: 'local',
  acks: [],
  rows: [],
  memory: 'off',
  knowledge: false,
} as const;
it('L09 AC 56 and L09 AC 77 suppress workspace memory, global skills and knowledge by default', () => {
  expect(externalAccess(request)).toMatchObject({
    memorySearch: false,
    knowledgeSearch: false,
    workspaceMemory: false,
    skillScope: 'agent',
  });
  expect(
    externalAccess({ ...request, memory: 'pinned-and-recall', knowledge: true }),
  ).toMatchObject({ memorySearch: true, knowledgeSearch: true, workspaceMemory: false });
});
it('L09 AC 76 binds acknowledgement to runtime, exact target and every weak row', () => {
  const rows = [{ key: 'scope', letter: 'A' }] as const;
  const cli = { ...request, runtime: 'codex', rows };
  const ack = { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'N' }] };
  expect(externalAccess(request)).not.toBeNull();
  expect(externalAccess(cli)).toBeNull();
  expect(externalAccess({ ...cli, rows: [] })).not.toBeNull();
  expect(externalAccess({ ...cli, acks: [ack] })).not.toBeNull();
  expect(externalAccess({ ...cli, targetKey: 'remote', acks: [ack] })).toBeNull();
  expect(externalAccess({ ...request, audience: 'workspace' })).toBeNull();
});
it('L09 AC 61 separates paired and unpaired senders even with delimiter characters', () => {
  const account = 'acc_01JF0000000000000000000000';
  expect(() => bridgeKey('a', 'b', 'c')).toThrow();
  expect(bridgeKey(account, 'b:c', 'd')).not.toBe(bridgeKey(account, 'b', 'c:d'));
  expect(bridgeKey(account, 'b', 'owner')).not.toBe(bridgeKey(account, 'b', 'other'));
});
it('L09 AC 62 wraps tainted delivery and marks the destination only when needed', () => {
  const marked: string[] = [];
  const deliver = (taint: 'clean' | 'tainted') =>
    deliverMessage(
      'body',
      taint,
      () => marked.push('tainted'),
      (text) => 'untrusted ' + text,
    );
  expect(deliver('clean')).toBe('body');
  expect(marked).toEqual([]);
  expect(deliver('tainted')).toBe('untrusted body');
  expect(marked).toEqual(['tainted']);
});
