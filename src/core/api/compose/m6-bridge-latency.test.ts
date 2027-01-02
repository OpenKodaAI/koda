import { expect, it, onTestFinished, vi } from 'vitest';
import * as runtimeApi from '../../runtimes';
import { liveFixture } from '../../../../test/fixtures/m6-bridge';
import { timed } from '../../../../test/fixtures/m5-workload';

it.runIf(process.env['KODA_RUNTIME_BENCH'] === 'local')(
  'L05 §8: pre-tool-use helper round trips to the active policy in 20 ms p95',
  { timeout: 60_000 },
  async ({ annotate }) => {
    const { m3, rt, start, turn, invoke } = await liveFixture('claude-cli');
    const opened = vi.spyOn(runtimeApi, 'openRuntimeBridge');
    const decisions = vi.spyOn(m3.guardrails.policy.guardrails, 'decide');
    onTestFinished(() => {
      opened.mockRestore();
      decisions.mockRestore();
    });
    const handle = await rt.start(start);
    const bridge = await opened.mock.results.at(-1)?.value;
    if (!bridge) throw new Error('Missing endpoint');
    await rt.send(handle, turn);
    let index = 0;
    try {
      const stats = await timed(async () => {
        const before = decisions.mock.calls.length;
        const result = await invoke(['pre-tool-use', ...bridge.args], {
          tool_use_id: 'read-' + ++index,
          tool_name: 'Read',
          tool_input: { file_path: 'notes.md' },
        });
        expect(decisions.mock.calls.length).toBeGreaterThan(before);
        expect(result.code).toBe(0);
        expect(result.data).toMatch(/"permissionDecision":"(allow|ask)"/);
      });
      await annotate(JSON.stringify(stats));
      expect(stats.p95).toBeLessThanOrEqual(20);
    } finally {
      await rt.dispose(handle);
    }
  },
);
