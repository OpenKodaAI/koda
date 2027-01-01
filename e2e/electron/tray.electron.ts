import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type ElectronApplication } from '@playwright/test';
import { defaultRoutes } from '../../test/fake-provider-http';
import { closeWindow } from './background-quit';
import { test, type DesktopScenario } from './desktop';
import { mainWindow, rpc, supervisor } from './launch';

/**
 * The tray in the real app (L01 §5.5, §5.6, L28 §5.6). The system draws it outside of every window,
 * so the test reads what main gave it and presses its lines there.
 */
type Line = { separator: true } | { label: string; run?(): void };
interface Globals {
  kodaTray: { view(): { look: string; tooltip: string; items: Line[] } };
}

const lines = (app: ElectronApplication) =>
  app.evaluate(() => {
    const { items } = (globalThis as unknown as Globals).kodaTray.view();
    return items.flatMap((item) => ('label' in item ? [item.label] : []));
  });
/** By its place among the lines that do something: the words follow the language of the system. */
const press = (app: ElectronApplication, place: number) =>
  app.evaluate((_electron, at) => {
    const { items } = (globalThis as unknown as Globals).kodaTray.view();
    const active = items.flatMap((item) => ('label' in item && item.run ? [item.run] : []));
    active.at(at)?.();
  }, place);
const look = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as Globals).kodaTray.view().look);
const windows = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const running = async (app: ElectronApplication) =>
  expect.poll(async () => (await supervisor(app)).state, { timeout: 30_000 }).toBe('running');

const OPEN = 0;
const PAUSE = 1;
const QUIT = -1;

/** An automation that is on, and an agent for it. */
async function automation(desktop: DesktopScenario, app: ElectronApplication, url: string) {
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  const connection = await rpc<{ value: { id: string } }>(app, 'providers.addConnection', {
    ...{ kind: 'local', brand: 'ollama', name: 'Fake Ollama', baseUrl: url },
  });
  const connectionId = connection.value.id;
  const credential = await rpc<{ value: { id: string } }>(app, 'providers.addCredential', {
    ...{ connectionId, kind: 'local', label: 'Local' },
  });
  await rpc(app, 'providers.test', { credentialId: credential.value.id });
  await rpc(app, 'providers.syncModels', { connectionId });
  const [model] = await rpc<{ id: string }[]>(app, 'providers.models', { connectionId });
  const agent = await rpc<{ value: { id: string } }>(app, 'agents.create', {
    form: {
      ...{ templateId: null, name: 'Rhea', role: 'Helper', description: '' },
      mascot: { seed: 'rhea', shape: 'circle', hue: 'moss', accessory: 'none' },
      ...{ providerId: connectionId, modelId: model?.id, effort: 'medium' },
      instructions: 'Answer every question briefly and plainly, in one or two sentences.',
      ...{ tools: [], skills: [], disabledSkills: [], knowledge: [] },
    },
  });
  const created = await rpc<{ value: { id: string } }>(app, 'automations.create', {
    ...{ name: 'Every night', agentId: agent.value.id, prompt: 'Look.', hostId: null },
    trigger: { kind: 'schedule', cron: '0 3 * * *', tz: 'UTC' },
    destination: { kind: 'none', label: '' },
  });
  return created.value.id;
}

test('L01 §5.5: with an automation that is on, the tray keeps the app when the window closes', async ({
  desktop,
}) => {
  const server = await desktop.provider([...defaultRoutes]);
  const app = await desktop.launch({ provider: server });
  const page = await mainWindow(app);
  await running(app);
  const id = await automation(desktop, app, server.url);
  const before = await supervisor(app);
  await closeWindow(app, page);
  await expect.poll(() => windows(app)).toBe(0);
  expect(await supervisor(app)).toEqual(before);
  await expect.poll(async () => (await lines(app)).length).toBe(4);

  await press(app, OPEN);
  const again = await mainWindow(app);
  expect(await supervisor(app)).toEqual(before);

  // Main ends computer use itself and the Core engages. It lets go only in the app.
  await press(app, PAUSE);
  await expect.poll(() => look(app)).toBe('paused');
  expect(await rpc(app, 'guardrails.state')).toMatchObject({ killSwitch: { engaged: true } });
  expect(await lines(app)).toHaveLength(3);
  await rpc(app, 'guardrails.releaseKillSwitch', { confirm: true });
  await expect.poll(() => look(app)).toBe('normal');

  // Nothing keeps it any more. A Mac stays in the dock.
  await rpc(app, 'automations.setEnabled', { id, enabled: false });
  const exit = app.waitForEvent('close');
  await closeWindow(app, again);
  if (process.platform === 'darwin') {
    expect(await supervisor(app)).toEqual(before);
    await press(app, QUIT);
  }
  await exit;
});

test('L01 §5.6: a start at login shows only the tray, until somebody opens the app', async ({
  desktop,
}) => {
  const app = await desktop.launch({ args: ['--hidden'], beforeNavigation: true });
  // The first start of an empty folder can show "Updating your data…". Its end ends nothing.
  await running(app);
  await expect.poll(() => windows(app)).toBe(0);
  await expect.poll(async () => (await lines(app)).length).toBe(4);
  expect(existsSync(join(desktop.dataDir, 'background-told'))).toBe(false);

  await desktop.launchAgain(['--hidden']);
  expect(await windows(app)).toBe(0);
  await press(app, OPEN);
  await expect.poll(() => windows(app)).toBe(1);
  const exit = app.waitForEvent('close');
  await press(app, QUIT);
  await exit;
});
