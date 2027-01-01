import { describe, expect, it } from 'vitest';
import { fixtureId } from '../kernel';
import { MOCK_FEED_LIMITS } from '../feed';
import { SessionCredit } from './session-credit';

const oldSession = fixtureId('ses', 'from');
const nextSession = fixtureId('ses', 'to');
const at = (seq: number, sessionId = oldSession) => ({ sessionId, seq });
const snapshot = (seq: number, sessionId = oldSession) => ({
  kind: 'live.snapshot' as const,
  asOf: at(seq, sessionId),
  streaming: [],
  runs: [],
});
const delta = {
  kind: 'delta' as const,
  messageId: fixtureId('msg', 'stream'),
  blockIndex: 0,
  channel: 'text' as const,
  offset: 0,
  text: 'x',
  afterSeq: 1,
};

describe('L06 AC 14: session credit', () => {
  it('counts positions across a switch and frees a delta only when a later cursor is acknowledged', () => {
    const window = new SessionCredit({ bufferItems: 3, bufferBytes: MOCK_FEED_LIMITS.bufferBytes });
    window.record(snapshot(18));
    window.record({
      kind: 'session.switched',
      fromSessionId: oldSession,
      toSessionId: nextSession,
      reason: 'clear',
    });
    window.record(delta);
    window.ack(at(1, fixtureId('ses', 'elsewhere')));
    expect(window.record(snapshot(1, nextSession))).toEqual(at(0, nextSession));
    window.ack(at(18));
    expect(window.record(snapshot(1, nextSession))).toBeUndefined();
    expect(window.record(delta)).toEqual(at(1, nextSession));
    window.ack(at(1, nextSession));
    expect(window.record(delta)).toBeUndefined();
  });

  it('counts bytes, exempts heartbeats and resumes at the acknowledged session position', () => {
    const window = new SessionCredit(MOCK_FEED_LIMITS);
    window.record(snapshot(1));
    const chunk = { ...delta, text: 'x'.repeat(65_536) };
    for (let i = 0; i < 16; i += 1) expect(window.record(chunk)).toBeUndefined();
    expect(window.record({ kind: 'heartbeat', at: '2026-01-01T00:00:00.000Z' })).toBeUndefined();
    expect(window.record(chunk)).toEqual(at(1));
  });
});
