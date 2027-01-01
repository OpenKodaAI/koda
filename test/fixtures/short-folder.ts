import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A new folder with a short name and no link in it, for a home folder that gets sockets. The
 * temporary folder of macOS alone has 57 of the 103 bytes that the name of a socket may have there,
 * and a home folder of a person has about 15. What happens with a long one is a test of its own.
 */
export const shortFolder = (prefix: string): string =>
  realpathSync(mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', prefix)));
