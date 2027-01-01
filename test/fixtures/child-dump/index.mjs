import { writeFileSync } from 'node:fs';
import { argv, env } from 'node:process';

// Launched only with an explicit, synthetic environment from the process integration test.
writeFileSync('child.json', JSON.stringify({ argv: argv.slice(2), env }), {
  flag: 'wx',
  mode: 0o600,
});
