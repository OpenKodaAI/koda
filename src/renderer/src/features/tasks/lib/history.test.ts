import { describe, expect, it } from 'vitest';
import { parseEvent } from './history';

const read = (code: string, text = '') => parseEvent({ code, text });

describe('parseEvent (L17 §5.7)', () => {
  it('reads every code of the table', () => {
    expect(read('::created')).toEqual({ kind: 'created' });
    expect(read('::created:linear')).toEqual({ kind: 'created', source: 'linear' });
    expect(read('::status:in-review')).toEqual({ kind: 'status', stateId: 'in-review' });
    expect(read('::assigned:')).toEqual({ kind: 'assigned', agentId: '' });
    expect(read('::priority:high')).toEqual({ kind: 'priority', priority: 'high' });
    expect(read('::due:2026-10-02T18:00:00.000Z')).toEqual({
      kind: 'due',
      at: '2026-10-02T18:00:00.000Z',
    });
    expect(read('::due:')).toEqual({ kind: 'due' });
    expect(read('::labels:+bug,-docs')).toEqual({
      kind: 'labels',
      added: ['bug'],
      removed: ['docs'],
    });
    expect(read('::title')).toEqual({ kind: 'title' });
    expect(read('::run:failed:run_1')).toEqual({ kind: 'run', state: 'failed' });
    expect(read('::branch:rune/koda-1')).toEqual({ kind: 'branch', name: 'rune/koda-1' });
    expect(read('::pr:412')).toEqual({ kind: 'pull', number: '412' });
    expect(read('::resumed')).toEqual({ kind: 'resumed' });
    expect(read('::routing-failed')).toEqual({ kind: 'routing-failed' });
    expect(read('::external:conflict:title')).toEqual({
      kind: 'external',
      what: 'conflict',
      field: 'title',
    });
    expect(read('::external:held')).toEqual({ kind: 'external', what: 'held' });
  });

  it('never reads a comment as a code', () => {
    expect(read('::comment', '::status:done')).toEqual({ kind: 'comment', text: '::status:done' });
  });

  it('does not guess a code of a newer Core', () => {
    expect(read('::moonwalk:3')).toEqual({ kind: 'unknown' });
    expect(read('::run:paused')).toEqual({ kind: 'unknown' });
    expect(read('::constructor')).toEqual({ kind: 'unknown' });
  });
});
