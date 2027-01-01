import { describe, expect, it, vi } from 'vitest';
import { localWayName } from '../../link';
import type { HostFiles } from '../ports';
import { openLocalWay, type WayHost } from './local-way';

/** The way to a model server of this computer on a host without sockets (L24b §5.15). */

const ORIGIN = 'http://127.0.0.1:11434';
const FILE = `C:\\Users\\ana\\.koda\\n\\space\\run\\${localWayName(ORIGIN)}.port`;

function windowsHost() {
  const there = new Map<string, string>([[FILE, '1\n']]);
  const files: Partial<HostFiles> = {
    lstat: (path) => Promise.resolve(there.has(path) ? ({} as never) : null),
    create: async (path, data) => {
      if (there.has(path)) throw new Error('taken');
      there.set(path, Buffer.from(data).toString());
      return Promise.resolve();
    },
    replace: (from, to) => {
      there.set(to, there.get(from) ?? '');
      there.delete(from);
      return Promise.resolve();
    },
    remove: (path) => {
      if (!there.delete(path)) throw new Error('nothing there');
      return Promise.resolve();
    },
  };
  const host = {
    ...{ home: 'C:\\Users\\ana', namespace: 'space', os: 'windows' },
    ...{ files, script: () => Promise.reject(new Error('no shell of POSIX')) },
  } as unknown as WayHost;
  return { there, host };
}

describe('the way to a model server of this computer', () => {
  it('R5658: a Windows host gets a port and no script', async () => {
    const { there, host } = windowsHost();
    const close = vi.fn(() => Promise.resolve());
    const listen = vi.fn(() => Promise.resolve({ port: 50_123, close }));
    const { signal } = new AbortController();
    const way = await openLocalWay({ listen } as never, host, ORIGIN, signal);
    expect(listen).toHaveBeenCalledExactlyOnceWith({ port: 0 }, expect.any(Function));
    expect([...there]).toEqual([[FILE, '50123\n']]);
    await way.close();
    expect(close).toHaveBeenCalledOnce();
    expect(there.size).toBe(0);
  });
});
