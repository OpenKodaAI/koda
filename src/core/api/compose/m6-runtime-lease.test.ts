import { expect, it, onTestFinished, vi } from 'vitest';
import type { CliRequest } from '../../engine';
import { realpathAll } from '../../guardrails';
import { createLocalWorkspace } from '../../workspace';
import { acpDesktop, connect, register } from './m6-acp-client-fixture';
import * as access from './m6-runtime-access';
import * as leases from './m6-runtime-lease';

async function connected() {
  const auth = vi.spyOn(access, 'runtimeAccess');
  const pool = vi.spyOn(leases, 'runtimeLeases');
  onTestFinished(() => {
    auth.mockRestore();
    pool.mockRestore();
  });
  const app = await acpDesktop();
  const { child, kind, connectionId } = await register(app, 'Amber');
  const chat = await connect(app, child, kind, connectionId);
  const grants = auth.mock.results[0];
  const deps = pool.mock.calls[0]?.[0];
  if (!deps || grants?.type !== 'return') throw new Error('Missing runtime composition');
  const input: CliRequest = {
    ...chat.target,
    connectionId,
    conversationId: chat.conversationId,
    modelId: chat.modelId,
    mode: 'ask',
    unattended: false,
    external: false,
    device: false,
    tainted: false,
  };
  const request = {
    ...input,
    target: grants.value.authorize(input),
    signal: new AbortController().signal,
    runId: 'fixture',
  };
  return { app, deps, request };
}

it.each(['win32', 'linux'] as const)(
  'L05 AC 17 uses native paths only after verifying the original %s runtime scope',
  async (platform) => {
    const { app, deps, request } = await connected();
    const windows = platform === 'win32';
    const output = windows ? 'C:\\Users\\Test User\\Out' : '/data/Out';
    const extra = windows ? 'C:\\Users\\Test User\\Shared' : '/data/Shared';
    const tempDir = windows ? 'C:\\Users\\Test User\\tmp' : '/data/tmp';
    const roots = [output, extra, tempDir, tempDir + '-keep'];
    const write = realpathAll(roots, {
      flavour: windows ? 'win32' : 'posix',
      realpath: (path) => path,
    });
    const workingRoot = write[0]!;
    const workspace = createLocalWorkspace({
      platform,
      clock: app.clock,
      token: () => 'fixture',
      guard: () => 'outside_scope',
      sandbox: 'unsandboxed',
      trashDir: tempDir,
    });
    const policy = {
      read: write,
      write,
      denylist: [],
      cwd: workingRoot,
      hostId: null,
      outputDir: workingRoot,
      tempDir: null,
      caseInsensitive: windows,
    };
    const file = vi.fn<typeof deps.files.lease>((input) => ({
      cwd: input.cwd,
      outputDir: output,
      workspace: input.workspace,
      valid: input.valid,
      attachments: () => [],
      beforeTurn: async () => {},
      afterTurn: async () => {},
      release: async () => {},
    }));
    const { lease } = leases.runtimeLeases({
      ...deps,
      m3: { guardrails: { ...deps.m3.guardrails, scope: () => policy } },
      runner: {
        scopes: {
          forRun: async () => ({
            workingRoot,
            workspace,
            hostId: null,
            tempDir,
            resolvePath: async () => {
              throw new Error('No file access expected');
            },
          }),
        },
      },
      files: { lease: file },
    });
    const active = await lease(request);
    expect(active.cwd).toBe(output);
    expect(file.mock.calls[0]?.[0].writeRoots).toEqual([output, extra, tempDir + '-keep']);
    await active.release();
    for (const changed of [windows ? output : output + '/.', workingRoot.toLowerCase(), extra]) {
      policy.cwd = changed;
      await expect(lease(request)).rejects.toMatchObject({ code: 'runtime.ack_stale' });
    }
    expect(file).toHaveBeenCalledTimes(1);
  },
);
