import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localFixture } from './testing';

describe('LocalWorkspace: processes, watch and ports (L08 AC 13)', () => {
  let f: ReturnType<typeof localFixture>;
  beforeEach(() => {
    f = localFixture();
  });
  afterEach(() => f.cleanup());

  it('exec passes stdin; abort kills the group with SIGTERM, then SIGKILL after the grace', async () => {
    const controller = new AbortController();
    const handle = await f.ws.exec('cat', [], {
      cwd: f.root,
      env: { PATH: '/usr/bin' },
      timeoutMs: 0,
      signal: controller.signal,
      stdin: new TextEncoder().encode('in'),
    });
    const child = f.children.at(-1);
    expect(child?.request.command).toBe('cat');
    expect(new TextDecoder().decode(child?.stdin[0])).toBe('in');
    expect(child?.stdinEnded).toBe(true);
    controller.abort();
    expect(child?.signals).toEqual(['SIGTERM']);
    f.clock.advance(5_000);
    expect(child?.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect((await handle.exited).signal).toBe('SIGKILL');
  });

  it('spawn with a pty passes the terminal size; streaming is accepted and changes nothing', async () => {
    const handle = await f.ws.spawn(['sh', '-c', 'true'], {
      cwd: f.root,
      env: {},
      timeoutMs: 0,
      signal: new AbortController().signal,
      pty: { cols: 120, rows: 40, term: 'xterm-256color' },
      streaming: true,
    });
    expect(f.children.at(-1)?.request).toMatchObject({ pty: { cols: 120, rows: 40 } });
    f.children.at(-1)?.exit(0);
    expect((await handle.exited).exitCode).toBe(0);
  });

  it('watch is native with a null interval on a local target', async () => {
    const native = f.ws.watch(f.root, { recursive: true, ignore: [] }, () => undefined);
    expect(native.mode).toBe('native');
    expect(native.pollIntervalMs).toBeNull();
    native[Symbol.dispose]();
  });

  it.skipIf(process.platform !== 'linux')(
    'listeningSockets maps listeners to a process and its descendants',
    async () => {
      expect(await f.ws.listeningSockets([100])).toEqual([
        { inode: '777', pid: 101, port: 5173, address: '127.0.0.1' },
      ]);
      expect(await f.ws.listListeningPorts([100])).toEqual([5173]);
      expect(await f.ws.listListeningPorts([999])).toEqual([]);
      expect(await f.ws.forward(5173)).toMatchObject({ localPort: 5173 });
    },
  );
});
