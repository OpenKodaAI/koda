/* global process -- a Node script; the lint config gives Node globals to TypeScript files only */
// Writes `test/fixtures/db/v<schema>.sqlite` (L28 §5.7, R4573): a small database of the newest
// migration, made by a Core with the fake clock and the scripted model. Commit the file with the
// release. Run it again when a migration was added before the release, and delete the older file.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'test/fixtures/db'), { recursive: true });
const { status } = spawnSync(
  process.execPath,
  [
    join(root, 'node_modules/vitest/vitest.mjs'),
    ...['run', '--project', 'node', '--maxWorkers=1', '--testTimeout=60000'],
    'src/core/api/compose/m11-db-fixture.test.ts',
  ],
  { cwd: root, stdio: 'inherit', env: { ...process.env, KODA_WRITE_DB_FIXTURE: '1' } },
);
process.exit(status ?? 1);
