import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { loopSeedReader } from './seed';

/** What a fresh drive seeds A's loop limits with (L09 §5.12; guardrails fixer's request). */

let h: EngineHarness | undefined;
afterEach(() => h?.close());

describe('loop seed', () => {
  it('counts only the time spent running, over every earlier interval', () => {
    h = engineHarness(migratedTestDb());
    const { conversationId } = h.addAgent('Rune');
    const sent = h.send(conversationId, 'hi');
    expect(h.status(sent.runId)).toBe('running');
    h.clock.advance(5_000);
    h.core.transitions.apply(sent.runId, 'approval_requested', 'system');
    h.clock.advance(3_000);
    h.core.transitions.apply(sent.runId, 'answered', 'local-desktop', { slotFree: true });
    h.clock.advance(2_000);
    h.core.transitions.apply(sent.runId, 'approval_requested', 'system');
    h.clock.advance(60_000);
    expect(loopSeedReader(h.ctx)(sent.runId)).toEqual({
      runningMs: 7_000,
      failures: 0,
      repeatedResults: 0,
      lastCall: null,
      identical: 0,
    });
  });

  it('a run found running at boot counts only up to its last event, never the downtime', () => {
    h = engineHarness(migratedTestDb());
    const { conversationId } = h.addAgent('Rune');
    const sent = h.send(conversationId, 'hi');
    const session = h.db.conn
      .prepare('select session_id from runs where id = ?')
      .pluck()
      .get(sent.runId) as string;
    h.clock.advance(4_000);
    h.db.write((tx) =>
      h?.ctx.log.append(tx, session, {
        type: 'step.started',
        principal: 'system',
        runId: sent.runId,
        stepId: 'stp_00000000000000000000000001',
        payload: { stepId: 'stp_00000000000000000000000001', kind: 'model' },
      }),
    );
    // The Core died here and came back an hour later.
    h.clock.advance(3_600_000);
    h.core.transitions.apply(sent.runId, 'boot_found', 'system', { autoResume: false });
    expect(h.status(sent.runId)).toBe('interrupted');
    expect(loopSeedReader(h.ctx)(sent.runId).runningMs).toBe(4_000);
  });
});
