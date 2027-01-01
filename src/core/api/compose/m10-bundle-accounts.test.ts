import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { HostAccount } from '../../integrations';
import { bundleAccounts } from './m10-bundle-accounts';

/** A bundle is stored, so nothing in it may be a secret (L24b §5.10). */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const accounts = (found: Partial<HostAccount>) =>
  bundleAccounts(t, {
    lending: {
      describe: () => ({ method: 0, label: 'Ada', externalId: '7', credentials: [], ...found }),
    },
    redactor: { redact: (text) => ({ text: text.replaceAll('s3cret', '…'), count: 0 }) as never },
  });
const id = 'acc_01JF0000000000000000000000';

it('L24b §5.10: a name or an address of an account takes no secret along', () => {
  const made = accounts({
    label: `s3cret ${'x'.repeat(300)}`,
    externalId: 'team/s3cret',
    baseUrl: 'https://ada:s3cret@git.example.com/?token=s3cret#s3cret',
  }).entry('gitlab', id, 'home');
  expect(made).toMatchObject({ externalId: 'team/…', baseUrl: 'https://git.example.com' });
  expect(made?.label).toHaveLength(200);
  expect(JSON.stringify(made)).not.toContain('s3cret');
  // The host compares it with the address of a project, letter for letter.
  expect(
    accounts({ baseUrl: 'https://git.example.com' }).entry('gitlab', id, 'home'),
  ).toMatchObject({ baseUrl: 'https://git.example.com' });
});

it('L16 §5.11: an integration works on the host only when every account of the agent may', () => {
  const ref = 'secret://sec_01JF0000000000000000000000';
  const credentials = [{ field: 'token', ref }];
  expect(accounts({ credentials }).travel('gitlab', [id])).toBe(true);
  expect(accounts({}).travel('gitlab', [id])).toBe(false);
  expect(accounts({ credentials }).entry('gitlab', id, 'home')?.credentials).toEqual([]);
});
