import { spawnSync } from 'node:child_process';

const namespaces = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', 'true'];
/** Whether this computer can make the sandbox of L09 §5.10 on Linux. */
export const hasBwrap = process.platform === 'linux' && spawnSync('bwrap', namespaces).status === 0;
