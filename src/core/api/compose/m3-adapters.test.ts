import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { ProcessSpawner, SpawnRequest, SpawnedProcess } from '../../processes';
import { streamingSpawnerOf } from './streaming-spawner';

/** A `ProcessSpawner` whose child writes `out` and `err`, then exits 0; records the request. */
function fakeSpawner(out: string[], err: string[]) {
  const requests: SpawnRequest[] = [];
  const spawner: ProcessSpawner = {
    spawn(request) {
      requests.push(request);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      const written: string[] = [];
      stdin.on('data', (chunk: Buffer) => written.push(chunk.toString()));
      queueMicrotask(() => {
        for (const text of out) stdout.write(text);
        for (const text of err) stderr.write(text);
        stdout.end();
        stderr.end();
      });
      const child: SpawnedProcess & { written: string[] } = {
        processId: 'prc_fake',
        pid: 4242,
        kill: () => undefined,
        exited: Promise.resolve({ exitCode: 0, signal: null }),
        stdin,
        stdout,
        stderr,
        stop: () => Promise.resolve({ escalated: false }),
        written,
      };
      return Promise.resolve(child);
    },
  };
  return { spawner, requests };
}

const base = {
  owner: 'tool' as const,
  runId: null,
  stepId: null,
  command: '/bin/sh',
  args: ['-c', 'true'],
  cwd: '/tmp',
  env: {},
  sandboxed: false,
};

describe('streamingSpawnerOf (P → T, M3 integration)', () => {
  it('merges stdout and stderr into one output stream and keeps the process group of the leader', async () => {
    const { spawner, requests } = fakeSpawner(['a', 'b'], ['c']);
    const proc = await streamingSpawnerOf(spawner, 'linux').spawn({ ...base, stdin: 'null' });
    const chunks: string[] = [];
    for await (const chunk of proc.output) chunks.push(new TextDecoder().decode(chunk));
    expect(chunks.join('')).toHaveLength(3);
    expect(new Set(chunks.join(''))).toEqual(new Set(['a', 'b', 'c']));
    expect(proc.pgid).toBe(4242);
    expect(requests[0]?.stdin).toBe('ignore');
  });

  it('keeps a sandboxed request and its profile for P to confine (never Sandbox.wrap)', async () => {
    const { spawner, requests } = fakeSpawner([], []);
    const profile = { roots: [] } as never;
    await streamingSpawnerOf(spawner, 'linux').spawn({
      ...base,
      sandboxed: true,
      profile,
      stdin: 'pipe',
    });
    expect(requests[0]).toMatchObject({ sandboxed: true, profile, stdin: 'pipe' });
  });

  it('refuses a pseudo-terminal instead of running without one', async () => {
    const { spawner, requests } = fakeSpawner([], []);
    await expect(
      streamingSpawnerOf(spawner, 'linux').spawn({
        ...base,
        stdin: 'pipe',
        pty: { cols: 80, rows: 24, term: 'xterm' },
      }),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' });
    expect(requests).toEqual([]);
  });

  it('has no process group on Windows', async () => {
    const { spawner } = fakeSpawner([], []);
    const proc = await streamingSpawnerOf(spawner, 'win32').spawn({ ...base, stdin: 'null' });
    expect(proc.pgid).toBeNull();
  });
});
