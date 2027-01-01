import { expect, it, onTestFinished } from 'vitest';
import { sandboxVerdict, probeBundledSandbox } from './smoke';
import { sandboxOrSkip, tempDir } from '../kernel/testing';
import { createProbeRunner, type ProbeRunner } from '../processes';

const unavailable = (reason: 'userns_restricted' | 'helper_failed' | 'rg_missing') => ({
  status: 'unavailable' as const,
  reason,
  reasonKey: `guardrails.sandbox.reason.${reason}`,
});

it('L29 AC 2: the smoke run says that a system allows no sandbox and does not fail for it', () => {
  expect(sandboxVerdict(unavailable('userns_restricted'))).toBe('unavailable: userns_restricted');
  const active = { status: 'active' as const, reason: null, reasonKey: null };
  expect(sandboxVerdict(active)).toBe('active');
  expect(sandboxVerdict({ ...active, bwrap: '/data/bwrap' })).toBe(
    'active with a bubblewrap of Koda',
  );
});

it('L29 AC 2: the smoke run fails for a sandbox whose files in the package do not start', () => {
  expect(() => sandboxVerdict({ ...unavailable('helper_failed'), detail: 'bwrap: x' })).toThrow(
    'helper_failed: bwrap: x',
  );
  expect(() => sandboxVerdict(unavailable('rg_missing'))).toThrow('rg_missing');
});

it.skipIf(process.platform === 'win32')(
  'L29 AC 2: the smoke run confines one command where the system allows a sandbox',
  async (ctx) => {
    const folder = tempDir('koda-smoke-');
    onTestFinished(folder.cleanup);
    const said = await probeBundledSandbox(folder.path);
    sandboxOrSkip(said.startsWith('active'), ctx);
    expect(said).toMatch(/^active(?: with a bubblewrap of Koda)?, one command ran$/);
  },
);

it.runIf(process.platform === 'linux')(
  'L29 AC 2, R5671: a command runs with a copy of bubblewrap where the system holds its own one back',
  async (ctx) => {
    const folder = tempDir('koda-smoke-');
    onTestFinished(folder.cleanup);
    const real = createProbeRunner(process.env);
    // As Ubuntu 26.04 does it: what `/usr/bin/bwrap` starts has no capabilities.
    const held: ProbeRunner = {
      run: async (command, args, ...rest) =>
        command === 'bwrap' && args.at(-2) !== '--'
          ? { exitCode: 1, stdout: '', stderr: 'apply-seccomp: Permission denied', notFound: false }
          : real.run(command, args, ...rest),
    };
    const said = await probeBundledSandbox(folder.path, held);
    sandboxOrSkip(said.startsWith('active'), ctx);
    expect(said).toBe('active with a bubblewrap of Koda, one command ran');
  },
);
