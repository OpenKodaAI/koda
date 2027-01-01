import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { MODULE_CHECKS, runCheck } from './modules';

const folder = mkdtempSync(join(tmpdir(), 'koda-smoke-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it.for(MODULE_CHECKS.map((check) => [check.name, check] as const))(
  'L29 AC 2: the smoke run loads %s and uses it once',
  async ([, check]) => {
    await expect(Promise.resolve(check.run(folder))).resolves.toEqual(expect.any(String));
  },
);

it('L29 AC 2: a module without a build for a system is not available there, and a failure elsewhere', async () => {
  const broken = {
    name: 'sqlite-vec',
    noBuild: ['win32-arm64'],
    run: () => Promise.reject(new Error('Unsupported platform')),
  };
  await expect(runCheck(broken, folder, 'win32-arm64')).resolves.toEqual({
    ok: true,
    skipped: true,
  });
  await expect(runCheck(broken, folder, 'win32-x64')).resolves.toEqual({
    ok: false,
    error: 'Unsupported platform',
  });
});
