/** Loads what was compiled for one system: a wrong libc shows here and not at the first start. */
export const PROBE = [
  `const load = require('node:module').createRequire(process.argv[1]);`,
  `new (load('better-sqlite3'))(':memory:').close(); load('node-pty');`,
].join(' ');
