import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { createRedactor } from '../../secrets';
import type { ObjectFormat } from '../ports';
import { createProjectGit } from '../git';
import { caller, setup } from './fixture';

async function checkout(format: ObjectFormat) {
  const { api, p, repoId, deps, root } = await setup(migratedTestDb(), format, onTestFinished);
  const path = 'a.md';
  await writeFile(join(root, path), 'modified\n');
  const worktreeId = p.access.primary(repoId).worktreeId;
  const controller = new AbortController();
  const options = { ...caller, signal: controller.signal };
  const diff = () => api.diff({ worktreeId, path, staged: false }, options);
  const kill = vi.fn();
  const output = {
    chunks: async function* () {
      yield Buffer.alloc(0);
    },
    exitCode: 0,
    maxBytes: 32 * 1024 * 1024,
    returnedBytes: -1,
  };
  const git = createProjectGit({
    workspace: {
      ...deps.workspace,
      async exec(command, args, opts) {
        expect(command).toBe('git');
        expect(opts).toMatchObject({ owner: 'git', stdoutOnly: true, sandboxed: false });
        expect(args).toContain('core.fsmonitor=false');
        const patch = args.includes('diff');
        if (patch) {
          expect(opts.timeoutMs).toBe(15000);
          expect(args).toContain('--no-textconv');
          expect(args).toContain('--no-ext-diff');
        }
        return {
          pid: 12,
          pgid: 12,
          kill,
          write() {},
          endInput() {},
          output: patch
            ? output.chunks()
            : (async function* () {
                if (args.includes('version')) yield Buffer.from('git version 2.39.0\n');
                else yield Buffer.from('local\0file:config\0core.bare\nfalse\0');
              })(),
          exited: Promise.resolve({ exitCode: patch ? output.exitCode : 0, signal: null }),
        };
      },
    },
    env: {},
    authorize: async () => {
      throw new KodaError('git.network');
    },
  });
  const run = deps.git.run;
  deps.git.run = async (input) => {
    if (input.argv[0] !== 'diff') return run(input);
    const result = await git.run({ ...input, maxBytes: output.maxBytes });
    output.returnedBytes = result.stdout.byteLength;
    return result;
  };
  const redactor = createRedactor();
  deps.redact = vi.fn((s: string) => redactor.redact(s).text);
  return { controller, diff, output, kill, redactor, deps, file: join(root, path) };
}

describe.each(['sha1', 'sha256'] as const)('L20 AC 1 / §8: %s working patch', (format) => {
  it('consumes each borrowed byte before advancing, including split headers, UTF-8 and CRLF', async () => {
    const { diff, output } = await checkout(format);
    output.chunks = async function* () {
      const view = Buffer.alloc(1);
      for (const byte of Buffer.from('@@ -2,2 +5,2 @@ title\r\n-old\r\n+é漢𐐀\r\n rest')) {
        view[0] = byte;
        yield view;
      }
      view.fill(0);
    };
    const result = await diff();
    expect(result.hunks).toEqual([
      {
        header: '@@ -2,2 +5,2 @@ title\r',
        lines: [
          { kind: 'del', content: 'old\r', oldNumber: 2 },
          { kind: 'add', content: 'é漢𐐀\r', newNumber: 5 },
          { kind: 'context', content: 'rest', oldNumber: 3, newNumber: 6 },
        ],
      },
    ]);
    expect(output.returnedBytes).toBe(0);
  });

  it('L03 §5.6: redacts complete exact, token and long multiline matches split across reads', async () => {
    const { diff, output, redactor } = await checkout(format);
    const exact = 'synthetic-' + 'abc'.repeat(8);
    redactor.prime('fixture', [exact], 'fixture');
    output.chunks = async function* () {
      yield Buffer.from('@@ -0,0 +1,5 @@\n+' + exact.slice(0, 10));
      yield Buffer.from(exact.slice(10) + '\n+ghp_' + 'A'.repeat(10));
      yield Buffer.from('A'.repeat(16) + '\n+-----BEGIN PRIVATE KEY-----\n+' + 'x'.repeat(18000));
      yield Buffer.from('\n+-----END PRIVATE KEY-----\n');
    };
    const { hunks } = await diff();
    const lines = hunks[0]?.lines.map((line) => line.content);
    expect(lines?.length).toBe(3);
    for (const [i, label] of ['[secret:fixture]', '[redacted:github]', '[redacted:pem]'].entries())
      expect(lines?.[i] === label).toBe(true);
  });

  it('withholds an edited target and aborts even during the final reveal check', async () => {
    const { controller, diff, output, file, deps } = await checkout(format);
    output.chunks = async function* () {
      yield Buffer.from('@@ -1 +1 @@\n-old\n+obsolete\n');
      await writeFile(file, 'replacement text\n');
    };
    await expect(diff()).rejects.toMatchObject({ code: 'code.hash_stale' });
    output.chunks = async function* () {
      yield Buffer.from('@@ -1 +1 @@\n-old\n+next\n');
    };
    const read = deps.workspace.readFile;
    deps.workspace.readFile = async (...args) => {
      const result = await read(...args);
      if (args[0] === file) controller.abort(new KodaError('rpc.cancelled'));
      return result;
    };
    await expect(diff()).rejects.toMatchObject({ code: 'rpc.cancelled' });
  });

  it('accepts a stable deletion and rejects a working file recreated during the patch', async () => {
    const { diff, output, file } = await checkout(format);
    await rename(file, file + '.saved');
    const patch = Buffer.from('@@ -1 +0,0 @@\n-old\n');
    output.chunks = async function* () {
      yield patch;
    };
    await expect(diff()).resolves.toMatchObject({ status: 'deleted', removed: 1 });
    output.chunks = async function* () {
      yield patch;
      await writeFile(file, 'restored\n');
    };
    await expect(diff()).rejects.toMatchObject({ code: 'code.hash_stale' });
  });

  it('accepts a buffered adapter and rejects duplicate streamed and buffered replies', async () => {
    const { deps, diff } = await checkout(format);
    const run = deps.git.run;
    const stdout = Buffer.from('@@ -1 +1 @@\n-old\n+buffered\n');
    let mixed = false;
    deps.git.run = async (input) => {
      if (input.argv[0] !== 'diff') return run(input);
      if (mixed) input.onDiffChunk?.(stdout);
      return { stdout, exitCode: 0 };
    };
    await expect(diff()).resolves.toMatchObject({ added: 1, removed: 1 });
    mixed = true;
    await expect(diff()).rejects.toMatchObject({ code: 'core.internal' });
  });

  it('rejects a working file replaced during the last content check', async () => {
    const { diff, output, file, deps } = await checkout(format);
    output.chunks = async function* () {
      yield Buffer.from('@@ -1 +1 @@\n-old\n+before\n');
    };
    const read = deps.workspace.readFile;
    deps.workspace.readFile = async (...args) => {
      const result = await read(...args);
      if (args[0] === file) await writeFile(file, 'changed during reveal\n');
      return result;
    };
    await expect(diff()).rejects.toMatchObject({ code: 'code.hash_stale' });
  });

  it('rejects abort, nonzero exit, incomplete UTF-8, oversized output and invalid line numbers', async () => {
    const { controller, diff, output, kill, deps } = await checkout(format);
    const patch = Buffer.from('@@ -0,0 +1 @@\n+safe\n');
    output.chunks = async function* () {
      yield patch;
    };
    output.exitCode = 2;
    await expect(diff()).rejects.toMatchObject({ code: 'git.command_failed' });
    output.exitCode = 0;
    output.maxBytes = patch.length - 1;
    await expect(diff()).rejects.toMatchObject({ code: 'rpc.payload_too_large' });
    expect(kill).toHaveBeenCalledWith('SIGKILL');
    output.maxBytes = patch.length + 1;
    output.chunks = async function* () {
      yield patch;
      yield Buffer.from([0xc3]);
    };
    await expect(diff()).rejects.toMatchObject({ code: 'core.internal' });
    output.maxBytes = 2 * 1024 * 1024;
    output.chunks = async function* () {
      yield patch;
      yield Buffer.alloc(1024 * 1024, 97);
      yield Buffer.from([0xff]);
    };
    await expect(diff()).rejects.toMatchObject({ code: 'core.internal' });
    expect(kill).toHaveBeenCalledTimes(2);
    expect(deps.redact).not.toHaveBeenCalled();
    output.chunks = async function* () {
      yield Buffer.from('@@ -0 +0 @@\n+bad');
    };
    await expect(diff()).rejects.toMatchObject({ code: 'core.internal' });
    output.chunks = async function* () {
      yield patch;
      controller.abort(new KodaError('rpc.cancelled'));
      yield Buffer.from('x');
    };
    await expect(diff()).rejects.toMatchObject({ code: 'rpc.cancelled' });
  });
});
