import { join } from 'node:path';
import {
  createEventStore,
  createChangeFeed,
  MIGRATIONS,
  openDb,
  runMigrations,
} from '../../../src/core/db';
import { createDomainBus } from '../../../src/core/kernel';
import { tempDir, testKernel } from '../../../src/core/kernel/testing';
import { createProcesses } from '../../../src/core/processes';
import { isNeverPassed } from '../../../src/core/secrets';

export function launchTestDb() {
  const dir = tempDir('mcp-');
  const kernel = testKernel();
  const dbFile = join(dir.path, 'test.db');
  const db = openDb(dbFile, kernel);
  runMigrations(db, {
    migrations: MIGRATIONS,
    appVersion: 'test',
    ...kernel,
    backupDir: dir.path,
    dbFile,
  });
  const feed = createChangeFeed({ db, ...kernel });
  const events = createEventStore({ db, ...kernel });
  const domainBus = createDomainBus();
  const processes = createProcesses({
    db,
    ...kernel,
    bootId: kernel.ids.ulid(),
    envPolicy: {
      isAllowedName: (name) => !isNeverPassed(name.toUpperCase()),
    },
  });
  return {
    ...kernel,
    db,
    feed,
    events,
    domainBus,
    mcpSpawner: processes.spawner,
    root: join(dir.path, 'mcp'),
    logs: join(dir.path, 'logs'),
    home: dir.path,
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot },
    close() {
      db.close();
      dir.cleanup();
    },
  };
}
export const desktop = { principal: 'local-desktop', clientId: 'desktop' } as const;
