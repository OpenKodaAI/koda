import { readdirSync, statSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { createExternalRuntimes, createRuntimeScratch } from '../../runtimes';
import { roleAdapterPorts } from './m6-role-call';
import { roleFixture } from './m6-role-call-fixture';

function peer(kind: 'codex' | 'claude-cli') {
  const output = new PassThrough();
  const emit = (msg: unknown) => output.write(JSON.stringify(msg) + '\n');
  let finish!: () => void;
  const exited = new Promise<{ exitCode: number; signal: null }>((resolve) => {
    finish = () => resolve({ exitCode: 0, signal: null });
  });
  const kill = vi.fn(() => {
    output.end();
    finish();
  });
  const sent: unknown[] = [];
  function write(data: Uint8Array) {
    const text = Buffer.from(data).toString();
    if (kind === 'claude-cli') {
      sent.push(text);
      return;
    }
    const msg = JSON.parse(text);
    sent.push(msg);
    const { id, method } = msg;
    if (method === 'initialize') emit({ id, result: {} });
    if (method === 'thread/start')
      emit({
        id,
        result: {
          approvalPolicy: 'untrusted',
          sandbox: { type: 'readOnly' },
          thread: { id: 'T' },
        },
      });
    if (method === 'turn/start') emit({ id, result: { turn: { id: 'turn' } } });
  }
  return {
    sent,
    emit,
    proc: { pid: 23, pgid: 23, output, exited, kill, write, endInput: () => {} },
  };
}

it.each(['codex', 'claude-cli'] as const)(
  'L05 AC 33, 44: %s titles use the real one-shot adapter, private scratch and one role debit',
  async (kind) => {
    const t = migratedTestDb();
    const h = roleFixture(t, seedToolRun(t));
    const registrations = vi.spyOn(h.installs, 'launch');
    h.facts.runtime = h.facts.installation = kind;
    const unexpected = vi.fn(async (): Promise<never> => {
      throw new Error('unexpected conversation lease');
    });
    const external = createExternalRuntimes({
      ...roleAdapterPorts(h.roles, { launch: unexpected, scratch: unexpected }),
      clock: t.clock,
      uuid: () => '12345678-1234-4234-8234-123456789abc',
      limits: () => ({ maxProcesses: 1, idleProcessMinutes: 1, turnCapMinutes: 1 }),
      capabilities: async () => h.caps,
      lifecycle: unexpected,
      established: unexpected,
      finished: unexpected,
      permission: unexpected,
      clientTool: unexpected,
      riskClasses: () => ['execute'],
    });
    const { sent, emit, proc } = peer(kind);
    const argv: string[] = [];
    const dirs: string[] = [];
    const workspace = h.deps.workspace;
    h.deps.external = () => external;
    h.deps.scratch = async (root) => {
      const scratch = await createRuntimeScratch(root);
      dirs.push(scratch.dir);
      return scratch;
    };
    h.deps.workspace = (cwd) => {
      const result = workspace(cwd);
      result.spawn = async (args, opts) => {
        expect(opts.cwd).toBe(cwd);
        expect(readdirSync(cwd)).toEqual([]);
        if (process.platform !== 'win32') expect(statSync(cwd).mode & 0o777).toBe(0o700);
        argv.push(...args);
        return proc;
      };
      return result;
    };
    try {
      const title = h.title();
      if (kind === 'codex') {
        await vi.waitFor(() =>
          expect(sent).toContainEqual(expect.objectContaining({ method: 'turn/start' })),
        );
        expect(sent).toContainEqual(
          expect.objectContaining({
            method: 'thread/start',
            params: expect.objectContaining({ sandbox: 'read-only', approvalPolicy: 'untrusted' }),
          }),
        );
        const params = { threadId: 'T', turnId: 'turn', itemId: 'c' };
        emit({ id: 101, method: 'item/commandExecution/requestApproval', params });
        emit({ id: 102, method: 'item/fileChange/requestApproval', params });
        await vi.waitFor(() =>
          expect(sent).toContainEqual({ id: 102, result: { decision: 'decline' } }),
        );
        expect(sent).toContainEqual({ id: 101, result: { decision: 'decline' } });
        emit({ method: 'item/agentMessage/delta', params: { ...params, delta: 'CLI title' } });
        emit({
          method: 'turn/completed',
          params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
        });
      } else {
        await vi.waitFor(() => expect(sent).toEqual(['Plan the launch']));
        expect(argv).toEqual(
          expect.arrayContaining([
            '--strict-mcp-config',
            '--no-session-persistence',
            '--tools',
            '--max-turns',
            '1',
          ]),
        );
        expect(argv[argv.indexOf('--tools') + 1]).toBe('');
        emit({ type: 'result', subtype: 'success', result: 'CLI title', is_error: false });
      }
      expect(await title).toBe('CLI title');
      expect(h.rows()).toEqual([
        expect.objectContaining({
          purpose: 'title',
          status: 'ok',
          credential_id: h.cli,
          runtime: kind,
          source: 'subscription',
          calls: null,
        }),
      ]);
      expect(unexpected).not.toHaveBeenCalled();
      expect(proc.kill).toHaveBeenCalledOnce();
      expect(h.released).toHaveLength(1);
      expect(registrations.mock.calls.map(([, , owner]) => owner)).toEqual([h.released[0], null]);
      expect(dirs).toHaveLength(kind === 'codex' ? 1 : 2);
      for (const dir of dirs) expect(() => statSync(dir)).toThrow();
    } finally {
      await external.close();
      h.close();
      t.close();
    }
  },
);
