import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';

/** Refuses a link, and waits for no writer of a pipe. Windows has neither flag. */
const FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

/**
 * The start of a text file, or undefined for everything that is not a plain file. A link could lead
 * to any file, so the path is looked at first and what was opened has to be the same file. Without
 * the flags that comparison is all that refuses a link (R4740).
 */
export function plainText(
  path: string,
  most: number,
  { flags = FLAGS, open = openSync }: { flags?: number; open?: typeof openSync } = {},
): string | undefined {
  try {
    const named = lstatSync(path, { bigint: true });
    if (!named.isFile()) return undefined;
    const fd = open(path, flags);
    try {
      const opened = fstatSync(fd, { bigint: true });
      if (!opened.isFile() || opened.dev !== named.dev || opened.ino !== named.ino)
        return undefined;
      const bytes = Buffer.alloc(most);
      return new TextDecoder().decode(bytes.subarray(0, readSync(fd, bytes, 0, most, 0)));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
