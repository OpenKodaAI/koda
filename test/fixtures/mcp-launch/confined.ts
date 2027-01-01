import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'vitest';
import { createMcpLauncher } from '../../../src/core/mcp/launch';
import { harness } from './harness';
import { createProcesses } from '../../../src/core/processes';
import { createSandbox, createSrtBackend } from '../../../src/core/sandbox';
import { createEgressProxy, randomToken } from '../../../src/core/egress-proxy';
import { realClock } from '../../../src/core/kernel';
import { sandboxOrSkip } from '../../../src/core/kernel/testing';
import { isListedEnvName, isNeverPassed } from '../../../src/core/secrets';

export async function confined(ctx: TestContext) {
  const h = await harness();
  const processes = createProcesses({
    ...h,
    clock: realClock,
    bootId: h.ids.ulid(),
    envPolicy: { isAllowedName: (name) => isListedEnvName(name) && !isNeverPassed(name) },
  });
  const backend = createSrtBackend();
  const sandbox = createSandbox({
    platform: process.platform,
    probe: processes.probe,
    backend,
    logger: h.logger,
    context: () => ({ home: h.home, dataDirs: [join(h.home, 'denied')], denylist: [] }),
    listDir: (path) => (existsSync(path) ? readdirSync(path) : []),
    osRelease: () => null,
    ripgrep: () => import('@vscode/ripgrep').then((m) => m.rgPath),
  });
  const status = await sandbox.probe();
  if (status !== 'active') {
    await h.cleanup();
    sandboxOrSkip(false, ctx, sandbox.reason() ?? status);
    return;
  }
  processes.setConfiner(sandbox);
  const proxy = createEgressProxy({
    policy: {
      decide: () => ({ allow: false, reason: 'not_allowed', hostClass: 'write-capable' }),
    },
    approvals: { raise: () => {} },
    events: { blocked: () => {} },
    token: randomToken,
    logger: h.logger,
    dialer: {
      connect: async () => {
        throw new Error('network not expected');
      },
    },
  });
  const m = createMcpLauncher({
    ...h,
    sandbox,
    mcpSpawner: processes.spawner,
    openEgress: (id) => proxy.open({ runId: id, agentId: id }),
  });
  ctx.onTestFinished(async () => {
    await m.close();
    await proxy.close();
    await backend.reset();
    await h.cleanup();
  });
  return { h, m };
}
