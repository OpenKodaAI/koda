import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createRunWatch, type RunWatch } from './watch';

let h: EngineHarness;
let watch: RunWatch;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  watch = createRunWatch(h.ctx, { onCommit: () => () => undefined });
});
afterEach(() => {
  watch.close();
  h.close();
});

/** What the gate says for a run in this state, or `null` while the call has to wait. */
async function gate(runtime: string, status: string) {
  const { conversationId } = h.addAgent('Agent ' + runtime);
  const { runId } = h.send(conversationId, 'go');
  h.db.write((tx) =>
    tx.conn.prepare('update runs set runtime=?,status=? where id=?').run(runtime, status, runId),
  );
  const waited = new AbortController();
  const answer = watch.untilCallable(runId, waited.signal);
  setImmediate(() => waited.abort());
  const said = await answer;
  return said === 'aborted' ? null : said;
}

it.each([
  ['running', 'running', 'running'],
  ['waiting_approval', null, 'running'],
  ['waiting_input', null, 'running'],
  ['paused', null, null],
  ['held', null, null],
  ['cancelled', 'ended', 'ended'],
])('R5851 a call in %s: native %s, in the turn of a CLI %s', async (status, native, cli) => {
  expect(await gate('native', status)).toBe(native);
  expect(await gate('codex', status)).toBe(cli);
});
