import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { recoveryHarness } from '../recovery/testing';
import { fixture } from './testing';
import { notifications } from './tools';

it.each(['tool.started' as const, 'tool.output' as const])(
  'R3081: boot classifies an unfinished %s once before considering auto-resume',
  async (type) => {
    const h = fixture(migratedTestDb());
    try {
      const recovery = recoveryHarness(h);
      const runId = recovery.runIn(h.conversationId, 'running', {
        runtime: 'codex',
        bootId: 'prior',
      });
      const sessionId = String(h.run(runId).session_id);
      const messageId = String(h.run(runId).input_message_id);
      const listener = notifications(
        { ...h.core, deps: h.deps },
        { runId, messageId, stop: new AbortController(), started: true },
        sessionId,
        h.agentId,
      );
      const callId = 'sensitive-reference';
      listener.accept({
        type: 'tool.requested',
        tool: 'execute',
        input: { argv: ['sensitive'] },
        callId,
        riskClasses: ['execute'],
      });
      listener.accept(
        type === 'tool.started' ? { type, callId } : { type, callId, chunk: 'sensitive' },
      );
      const pending = h.db.conn.prepare(
        "select value from kernel_meta where key glob 'runtime.pending.*'",
      );
      expect(pending.all()).toHaveLength(1);
      expect(JSON.stringify(pending.all())).not.toContain('sensitive');
      const result = recovery.boot.recover({
        previousBootStable: true,
        previousShutdown: 'running',
        bootId: 'current',
      });
      expect(result.unknown).toHaveLength(1);
      expect(result.interrupted).toEqual([runId]);
      expect(result.resumed).toEqual([]);
      expect(h.status(runId)).toBe('interrupted');
      expect(pending.all()).toEqual([]);
      h.cli.recover();
      expect(
        h.db.conn.prepare('select executor,status from tool_calls where run_id=?').all(runId),
      ).toEqual([{ executor: 'runtime', status: 'unknown' }]);
      expect(recovery.calls.raised).toEqual(result.unknown);
      expect(h.turns).toEqual([]);
    } finally {
      await h.close();
    }
  },
);
