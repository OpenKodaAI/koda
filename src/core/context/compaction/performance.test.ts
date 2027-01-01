import { expect, it } from 'vitest';
import { sample } from '../../../../test/fixtures/timing';
import { migratedTestDb, seedSession } from '../../db/testing';
import { fakeWorld, fakeRun } from '../testing';
import { createContext, o200kCount, catchUp } from '../index';
import { prunable } from './layout';
it.runIf(process.env['KODA_CONTEXT_PERF'] === '1')(
  'measures the L07 §8 context budgets with 1,000 messages',
  async () => {
    const t = migratedTestDb();
    try {
      const seed = seedSession(t.db, t.ids),
        w = fakeWorld(seed),
        ctx = createContext({ ...t, conversations: { get: () => undefined } });
      const id = t.ids.next('msg'),
        run = fakeRun(t.ids, seed, { inputMessageId: id });
      w.runs.set(run.runId, run);
      for (let n = 0; n < 1000; n++)
        w.history.push({
          kind: 'user',
          messageId: n === 999 ? id : t.ids.next('msg'),
          triggeredRunId: n === 999 ? run.runId : t.ids.next('run'),
          text: 'I need a status report ' + n,
          authorLabel: null,
          deliveredBy: null,
          status: 'complete',
          branch: 'current',
        });
      const rows = w.history.slice(0, 500).map((e, i) => ({
        id: e.messageId,
        seq: i + 1,
        author: 'person',
        name: 'Owner',
        text: e.text,
        tainted: false,
        attachments: [],
      }));
      const asm = ctx.assembler(w.ports),
        step = () => asm.assemble(run.runId, t.ids.next('stp'));
      const initial = await step();
      w.commit(initial.turnContext);
      expect(
        initial.request.messages.filter((m) => m.role === 'user').length,
      ).toBeGreaterThanOrEqual(1000);
      expect(ctx.accounting.contextUsage(run.sessionId)).not.toBeNull();
      const files = w.history.map((e) => ({
        ...e,
        attachments: [
          {
            name: 'report.txt',
            tokens: 1500,
            part: { type: 'text' as const, text: ' x'.repeat(1500) },
          },
        ],
      }));
      expect(prunable(files)).toHaveLength(997);
      const bytes = ' a'.repeat(5120);
      const samples = 30;
      const measurements = {
        assembly: await sample(samples, step),
        prune: await sample(samples, () => prunable(files)),
        usage: await sample(samples, () => ctx.accounting.contextUsage(run.sessionId)),
        estimate: await sample(samples, () => o200kCount(bytes)),
        catchup: await sample(samples, () =>
          catchUp({ agentId: 'self', throughSeq: 500, lastSeenSeq: 0, rows, onStarted: () => {} }),
        ),
      };
      console.warn('L07 timings in ms', JSON.stringify(measurements));
    } finally {
      t.close();
    }
  },
);
