import type * as FsPromises from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { privateRuntimeFile } from './scratch';

const io = vi.hoisted(() => ({
  lstat: vi.fn(),
  open: vi.fn(),
  unlink: vi.fn(),
}));

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  ...io,
}));

const first = 2n ** 54n;
function info(ino: bigint, birthtimeNs: bigint, options?: { bigint?: boolean }) {
  const exact = options?.bigint;
  return {
    ino: exact ? ino : Number(ino),
    birthtimeNs: exact ? birthtimeNs : undefined,
    dev: exact ? 1n : 1,
    mode: exact ? 0o600n : 0o600,
    isFile: () => true,
  };
}

it.each([
  ['original', first, 100n, 1],
  ['adjacent index', first + 1n, 100n, 0],
  ['reused index', first, 101n, 0],
] as const)(
  'L05 §5.6: private file cleanup distinguishes the %s',
  async (_name, ino, birth, count) => {
    expect(Number(ino)).toBe(Number(first));
    const initial = (options?: { bigint?: boolean }) => info(first, 100n, options);
    const close = vi.fn();
    io.open.mockResolvedValue({
      stat: async (options?: { bigint?: boolean }) => initial(options),
      writeFile: vi.fn(),
      close,
    });
    io.lstat.mockImplementation(async (_path, options) => initial(options));
    io.unlink.mockClear();
    const remove = await privateRuntimeFile('settings.json', 'synthetic');
    expect(close).toHaveBeenCalledOnce();
    io.lstat.mockImplementation(async (_path, options) => info(ino, birth, options));
    await remove();
    expect(io.unlink).toHaveBeenCalledTimes(count);
  },
);
