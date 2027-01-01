import { chmodSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tempDir } from '../../kernel/testing';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Commands without a sandbox on a host with a Core (L09 §5.10, §5.20, R5555). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const shell = {
  stream: [{ toolCall: { name: 'shell', args: { command: 'echo here' } } }],
  finish: 'tool-calls',
};

/** A computer whose sandbox does not start. */
function withoutSandbox() {
  const { path, cleanup } = tempDir('koda-no-sandbox-');
  onTestFinished(cleanup);
  writeFileSync(join(path, 'bwrap'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'bwrap'), 0o755);
  vi.stubEnv('PATH', `${path}${delimiter}${process.env['PATH'] ?? ''}`);
  onTestFinished(() => void vi.unstubAllEnvs());
}

// macOS has its sandbox at one fixed path, so a test cannot put another one before it.
describe.runIf(process.platform === 'linux')('a host without a sandbox', () => {
  it('L09 AC 65, L24b §5.15: a yes for the host at the desktop counts there, and so does a no', async () => {
    withoutSandbox();
    const h = await pair({ full: true });
    const { guardrails } = h.t.client;
    const run = async () => {
      await h.load([shell, said('Done')]);
      const { runId } = await h.send(await h.talk(), 'Say it');
      await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
      return h.host
        .prepare('select status, error_code, decision_reason from tool_calls where run_id = ?')
        .get(runId);
    };
    expect(await run()).toMatchObject({ status: 'denied', decision_reason: 'sandbox_unavailable' });
    await guardrails.setAllowUnsandboxed({ hostId: h.p.id, value: true, acknowledge: true });
    expect(await run()).toMatchObject({ status: 'done' });
    await guardrails.setAllowUnsandboxed({ hostId: h.p.id, value: false });
    expect(await run()).toMatchObject({ status: 'denied', decision_reason: 'sandbox_unavailable' });
  });
});
