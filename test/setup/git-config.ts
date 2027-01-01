import { join } from 'node:path';

/**
 * The Git of a computer reads settings of the whole computer, and so does Koda for the ends of lines
 * and the trust of TLS (L08 §5.12). A test must not depend on what an installer wrote there.
 *
 * Not through `new URL`: a test file with a jsdom environment has the `URL` of jsdom here, which
 * Node refuses as the address of a file.
 */
process.env['GIT_CONFIG_SYSTEM'] ??= join(import.meta.dirname, 'git-machine.config');
