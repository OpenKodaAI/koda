import { randomBytes } from 'node:crypto';
import { runRuntimeHelper } from '../api/runtime-helper';
import { realClock } from '../kernel';

const args = process.argv.slice(2);
const env = args.includes('--token-file')
  ? {}
  : { KODA_BRIDGE_TOKEN: process.env.KODA_BRIDGE_TOKEN };
const block = () => process.exit(args[0] === 'mcp' ? 1 : 2);

process.stdout.once('error', block);
void runRuntimeHelper(
  args,
  { stdin: process.stdin, stdout: process.stdout },
  env,
  randomBytes,
  realClock,
).then((code) => {
  // A timed-out pipe must not keep the process alive or release a partial decision.
  if (code !== 0) block();
  process.exitCode = 0;
}, block);
