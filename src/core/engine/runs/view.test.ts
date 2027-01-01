import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { readRun, toRunView } from './rows';
import { engineHarness, type EngineHarness } from './testing';

/** `RunView.sessionTaint` (L09 §5.15 for L03 §5.10; renderer fixer's request). */

let h: EngineHarness | undefined;
afterEach(() => h?.close());

describe('RunView', () => {
  it('carries the session taint: clean without a row, then the stored state', () => {
    const harness = engineHarness(migratedTestDb());
    h = harness;
    const { conversationId } = harness.addAgent('Ada');
    const { runId } = harness.send(conversationId, 'hello');
    const view = () => {
      const row = readRun(harness.db, runId);
      if (!row) throw new Error('no run');
      return toRunView(harness.db, row);
    };
    expect(view().sessionTaint).toBe('clean');
    const session = view().sessionId;
    harness.db.conn
      .prepare(
        "insert into session_taint (session_id, state, exposed_at, tainted_at, sources) values (?, 'tainted', 0, 0, '[]')",
      )
      .run(session);
    expect(view().sessionTaint).toBe('tainted');
  });
});
