import { describe, expect, it } from 'vitest';
import { activityOf, moodOf, runActivityOf, workingCount, ERROR_MS, SUCCESS_MS } from './mood';
import { fact } from './testing';

/** L10 §5.6.1 mood table, §5.6.2 activity line, AC 11 and 12 (table-driven). */

const NOW = Date.UTC(2026, 0, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const title = () => 'Plan';
const unread = () => true;

const mood = (
  facts: ReturnType<typeof fact>[],
  over: { paused?: boolean; failureUnread?: (id: string) => boolean } = {},
) =>
  moodOf({
    paused: over.paused ?? false,
    facts,
    now: NOW,
    failureUnread: over.failureUnread ?? unread,
  });

describe('mood (L10 §5.6.1)', () => {
  it('L10 AC 11: each row, first match wins', () => {
    const run = (over: Partial<ReturnType<typeof fact>>) => fact({ runId: 'run_1', ...over });
    const table: [string, ReturnType<typeof mood>['mood'], ReturnType<typeof fact>[], boolean?][] =
      [
        ['1 paused agent', 'sleeping', [run({ state: 'running', streamingText: true })], true],
        [
          '2 waiting approval',
          'waiting',
          [run({ state: 'waiting_approval' }), run({ runId: 'run_2', streamingText: true })],
        ],
        ['2 waiting input', 'waiting', [run({ state: 'waiting_input' })]],
        ['3 streaming text', 'speaking', [run({ openStep: 'model', streamingText: true })]],
        ['4 open tool step', 'working', [run({ openStep: 'tool' })]],
        ['5 running, no text', 'thinking', [run({ openStep: 'model' })]],
        [
          '6 every run held',
          'sleeping',
          [run({ state: 'held' }), run({ runId: 'run_2', state: 'paused' })],
        ],
        [
          '9 a queued run is not parked',
          'idle',
          [run({ state: 'held' }), run({ runId: 'run_2', state: 'queued' })],
        ],
        [
          '7 failed 1 min ago, unread',
          'error',
          [run({ state: 'failed', endedAt: iso(NOW - 60_000) })],
        ],
        [
          '7 expired after 10 min',
          'idle',
          [run({ state: 'failed', endedAt: iso(NOW - ERROR_MS - 1) })],
        ],
        [
          '8 completed 3 s ago',
          'success',
          [run({ state: 'completed', endedAt: iso(NOW - 3_000) })],
        ],
        [
          '8 expired after 8 s',
          'idle',
          [run({ state: 'completed', endedAt: iso(NOW - SUCCESS_MS) })],
        ],
        ['9 nothing', 'idle', []],
      ];
    for (const [name, expected, facts, paused] of table) {
      expect(mood(facts, { paused: paused ?? false }).mood, name).toBe(expected);
    }
  });

  it('L10 AC 11: rows 7 and 8 name their remaining time for the re-evaluation timer', () => {
    const done = fact({ runId: 'run_1', state: 'completed', endedAt: iso(NOW - 3_000) });
    expect(mood([done]).expiresIn).toBe(5_000);
    const failed = fact({ runId: 'run_2', state: 'failed', endedAt: iso(NOW - 60_000) });
    expect(mood([failed]).expiresIn).toBe(ERROR_MS - 60_000);
    expect(mood([]).expiresIn).toBeNull();
  });

  it('L10 AC 11: the error mood ends once its inbox item is read', () => {
    const failed = fact({ runId: 'run_1', state: 'failed', endedAt: iso(NOW - 60_000) });
    expect(mood([failed], { failureUnread: () => false }).mood).toBe('idle');
  });

  it('L10 AC 12: workingCount counts running and waiting runs, not queued, held or paused', () => {
    const facts = [
      fact({ runId: 'run_1', state: 'running' }),
      fact({ runId: 'run_2', state: 'waiting_approval' }),
      fact({ runId: 'run_3', state: 'waiting_input' }),
      fact({ runId: 'run_4', state: 'queued' }),
      fact({ runId: 'run_5', state: 'held' }),
      fact({ runId: 'run_6', state: 'paused' }),
      fact({ runId: 'run_7', state: 'completed', endedAt: iso(NOW) }),
    ];
    expect(workingCount(facts)).toBe(3);
  });
});

describe('activity line (L10 §5.6.2)', () => {
  it('follows the mood priority and is null when idle', () => {
    const tool = fact({
      runId: 'run_1',
      openStep: 'tool',
      activity: { key: 'agent.activity.tool', params: { tool: 'read_file' } },
    });
    expect(activityOf('working', tool, title)).toEqual(tool.activity);
    const speaking = fact({ runId: 'run_1', streamingText: true });
    expect(activityOf('speaking', speaking, title)).toEqual({
      key: 'agent.activity.replying',
      params: { conversation: 'Plan' },
    });
    expect(activityOf('thinking', fact({ runId: 'run_1' }), title)).toEqual({
      key: 'agent.activity.thinking',
      params: { conversation: 'Plan' },
    });
    const waiting = fact({
      runId: 'run_1',
      state: 'waiting_approval',
      request: { key: 'agent.activity.waiting' },
    });
    expect(activityOf('waiting', waiting, title)).toEqual({ key: 'agent.activity.waiting' });
    // Nothing says what the run asks for, so the conversation is named.
    expect(activityOf('waiting', { ...waiting, request: null }, title)).toEqual({
      key: 'agent.activity.waiting',
      params: { title: 'Plan' },
    });
    expect(activityOf('idle', null, title)).toBeNull();
    expect(activityOf('success', null, title)).toBeNull();
  });

  it('a run line is replying, the tool, or thinking', () => {
    expect(runActivityOf(fact({ runId: 'run_1', streamingText: true }), title).key).toBe(
      'agent.activity.replying',
    );
    expect(runActivityOf(fact({ runId: 'run_1' }), title).key).toBe('agent.activity.thinking');
  });
});
