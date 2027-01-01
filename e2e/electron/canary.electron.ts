import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { DesktopScenario, test } from './desktop';
import { rpc } from './launch';

test('L28 §7.2: the isolated main receives the synthetic parent marker', async ({ desktop }) => {
  const app = await desktop.launch();
  const present = await app.evaluate(() =>
    process.env['KODA_PARENT_CANARY']?.startsWith('KODA-CANARY-'),
  );
  expect(present).toBe(true);
  const boot = await rpc<{ settings: { workspace: { workspaceFolder: string } } }>(
    app,
    'system.boot',
  );
  const appData = await app.evaluate(({ app }) => app.getPath('appData'));
  expect(boot.settings.workspace.workspaceFolder).toBe(join(desktop.homeDir, 'Koda'));
  expect(boot.settings.workspace.workspaceFolder).not.toBe(join(appData, 'Koda'));
});

test('L28 I2: teardown detects a synthetic provider key copied into a request body', async ({
  playwright,
}) => {
  const scenario = new DesktopScenario(playwright._electron);
  const provider = await scenario.provider([]);
  const key = scenario.providerKey('sk-');
  provider.requests.push({
    method: 'POST',
    path: '/chat',
    headers: { authorization: 'Bearer ' + key },
    body: JSON.stringify({ prompt: key }),
  });
  await expect(scenario.dispose()).rejects.toThrow('synthetic marker in request');
  expect(existsSync(scenario.dataDir)).toBe(false);
});

test('L28 I2: teardown scans the disposable home before removing it', async ({ playwright }) => {
  const scenario = new DesktopScenario(playwright._electron);
  writeFileSync(join(scenario.homeDir, 'fixture.txt'), scenario.passphrase, 'utf16le');
  await expect(scenario.dispose()).rejects.toThrow('synthetic marker in file');
  expect(existsSync(scenario.homeDir)).toBe(false);
});
