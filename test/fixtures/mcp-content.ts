import { beforeEach, afterEach } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../src/core/db/testing';
import { testUpload } from '../../src/core/uploads/test-upload';
export { desktop, device } from '../../src/core/uploads/test-upload';
export let t: MigratedTestDb;
export let files: ReturnType<typeof testUpload>;
beforeEach(() => {
  t = migratedTestDb();
  files = testUpload(t);
});
afterEach(async () => {
  await files.close();
  t.close();
});
