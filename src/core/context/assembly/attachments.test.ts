import { expect, it, vi } from 'vitest';
import { testProfile, fakeRun } from '../testing';
import { testKernel } from '../../kernel/testing';
import { withFiles, imageTokens } from './attachments';
import type { HistoryEntry } from '../ports';
it('L07 AC 3, L07 AC 40: reserves image slots for newer messages and never adapts covered or pruned files again', async () => {
  const { ids } = testKernel();
  const run = fakeRun(ids, { agentId: 'a', sessionId: 's', conversationId: 'c' });
  const entries: HistoryEntry[] = Array.from({ length: 23 }, (_, n) => ({
    kind: 'user',
    messageId: String(n),
    triggeredRunId: null,
    authorLabel: null,
    deliveredBy: null,
    status: 'complete',
    branch: 'current',
    text: 'photo',
  }));
  const calls: string[] = [];
  const exposed: string[] = [];
  const out = await withFiles(
    {
      expose: (id) => exposed.push(id),
      list: () => [
        { name: 'photo', width: 2048, height: 2048, mime: 'image/jpeg', sizeBytes: 128 },
      ],
      parts: async (id, _model, _signal, opts) => {
        calls.push(id);
        return opts?.imageSlots
          ? [{ type: 'image', image: new Uint8Array([1]), mediaType: 'image/jpeg' }]
          : [{ type: 'text', text: '[old image]' }];
      },
    },
    entries,
    run,
    testProfile(),
    undefined,
    new Set(entries.slice(1).map((e) => e.messageId)),
    new Set(['1:0']),
  );
  expect(calls).toHaveLength(21);
  expect(exposed).toEqual([run.sessionId]);
  expect(out[2]).toMatchObject({ attachments: [{ part: { text: '[old image]' } }] });
  expect(out.at(-1)).toMatchObject({
    attachments: [{ tokens: imageTokens('anthropic', 2048, 2048) }],
  });
  expect(imageTokens('openai', 4096, 4096)).toBe(85 + 170 * 16);
  expect(imageTokens('google', 512, 512)).toBe(258);
});

it('L14 §5.4 keeps the active reader separate from steering, imported and older senders', async () => {
  const { ids } = testKernel();
  const device = `device:${ids.next('dev')}` as const;
  const sender = `device:${ids.next('dev')}` as const;
  const run = fakeRun(
    ids,
    { agentId: 'a', sessionId: 's', conversationId: 'c' },
    {
      initiatingPrincipal: device,
    },
  );
  const user = {
    kind: 'user',
    triggeredRunId: null,
    authorLabel: null,
    deliveredBy: null,
    status: 'complete',
    branch: 'current',
    text: '',
  } as const;
  const entries: HistoryEntry[] = [
    { ...user, messageId: 'import', principal: 'system' },
    { ...user, messageId: 'history', principal: 'local-desktop' },
    { ...user, messageId: 'current', triggeredRunId: run.runId },
    { ...user, messageId: 'steer', principal: sender },
  ];
  const calls = new Map<string, unknown>();
  await withFiles(
    {
      expose: (id) => expect(id).toBe(run.sessionId),
      list: () => [{ name: 'voice.wav', mime: 'audio/wav', sizeBytes: 100 }],
      parts: async (id, _model, _signal, options) => {
        calls.set(id, options);
        return [{ type: 'text', text: 'heard' }];
      },
    },
    entries,
    run,
    testProfile(),
  );
  for (const entry of entries) {
    if (entry.kind !== 'user') throw new Error('Unexpected assistant');
    expect(calls.get(entry.messageId)).toMatchObject({
      principal: entry.principal ?? device,
      reader: device,
      runId: run.runId,
    });
  }
});

it('L09 §5.15: history that never reaches the model leaves exposure unchanged', async () => {
  const { ids } = testKernel();
  const run = fakeRun(ids, { agentId: 'a', sessionId: 's', conversationId: 'c' });
  const user = {
    kind: 'user',
    triggeredRunId: null,
    authorLabel: null,
    deliveredBy: null,
    status: 'complete',
    branch: 'current',
    text: '',
  } as const;
  const parts = vi.fn(async () => []);
  const expose = vi.fn();
  const resources = {
    parts,
    expose,
    list: () => [{ name: 'hidden.txt', mime: 'text/plain', sizeBytes: 8 }],
  };
  await withFiles(
    resources,
    [
      { ...user, messageId: 'deleted', status: 'deleted' },
      { ...user, messageId: 'pruned' },
      { ...user, messageId: 'old', branch: 'rewound' },
      { ...user, messageId: 'covered' },
    ],
    run,
    testProfile(),
    undefined,
    new Set(['deleted', 'pruned', 'old']),
    new Set(['pruned:0']),
  );
  expect(parts).not.toHaveBeenCalled();
  expect(expose).not.toHaveBeenCalled();
});
