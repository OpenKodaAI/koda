import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Frame } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { chatCompletionStream, defaultRoutes, type FakeRoute } from '../../test/fake-provider-http';
import { test, type DesktopScenario } from './desktop';
import { mainWindow, rpc } from './launch';
import { enablePeer } from './mcp-peer';
import { createNativeChat, navigateToChat } from './native-chat';

const inspect = 'mcp__widget__inspect';
const save = 'mcp__widget__save';
const panel = 'iframe[title="ui://widget/panel"]';
const poll = { timeout: 20_000 };

function widgetModel(): FakeRoute {
  let requested = false;
  return ({ path, body }) => {
    if (!path.endsWith('/chat/completions') || !body.includes('"tools"')) return;
    if (requested) return chatCompletionStream('fake', 'Inspection complete.');
    requested = true;
    const tool = {
      index: 0,
      id: 'call_widget',
      type: 'function',
      function: { name: inspect, arguments: '{}' },
    };
    const chunk = (delta: unknown, finish_reason: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'widget',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'fake',
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      '\n\n';
    return {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      chunks: [
        chunk({ role: 'assistant', tool_calls: [tool] }, null),
        chunk({}, 'tool_calls'),
        'data: [DONE]\n\n',
      ],
    };
  };
}

async function pending(app: ElectronApplication, toolName: string) {
  const find = async () => {
    const { items } = await rpc<Awaited<ReturnType<KodaClient['approvals']['list']>>>(
      app,
      'approvals.list',
      { state: 'pending', kind: 'tool' },
    );
    return items.find((item) => item.toolName === toolName);
  };
  await expect.poll(find, poll).toBeDefined();
  const approval = await find();
  if (!approval) throw new Error('Missing pending widget approval');
  return approval;
}

async function inspectWidget(desktop: DesktopScenario, labs: boolean) {
  const provider = await desktop.provider([widgetModel(), ...defaultRoutes]);
  const app = await desktop.launch({ provider });
  const page = await mainWindow(app);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const { conversationId, agentId } = await createNativeChat(app, desktop, provider);
  const id = await enablePeer(app, desktop.homeDir, {
    name: 'widget',
    script: 's8-app.mjs',
    args: ['--desktop-fixture'],
    origins: ['https://allowed.test', 'https://undeclared.test'],
    tools: [inspect, save],
  });
  if (labs) await rpc(app, 'settings.set', { key: 'labs.mcpApps', value: true });
  const composer = await navigateToChat(page, conversationId);
  await composer.fill('Inspect the widget');
  await composer.press('Enter');
  const approval = await pending(app, inspect);
  expect(approval.agentId).toBe(agentId);
  const card = page.getByLabel(/Rhea needs a decision/);
  await card.getByRole('button', { name: 'Answer' }).click();
  await page
    .getByRole('button', { name: /Allow once/ })
    .first()
    .click();
  await expect(page.getByRole('main').getByText('Inspection complete.')).toBeVisible(poll);
  const requests = provider.requests.filter(
    (r) => r.path.endsWith('/chat/completions') && r.body.includes('"tools"'),
  );
  expect(requests[0]?.body.includes(inspect)).toBe(true);
  expect(requests[0]?.body.includes(save)).toBe(false);
  expect(requests.at(-1)?.body.includes('Widget fallback')).toBe(true);
  expect(requests.some((r) => r.body.includes('SDK widget'))).toBe(false);
  const trace = () => readFile(join(desktop.homeDir, 'widget.trace'), 'utf8');
  return { app, id, page, trace, runId: approval.runId };
}

test('L15 AC 18: default desktop shows the translated notice without reading the SDK app', async ({
  desktop,
}) => {
  const { page, trace } = await inspectWidget(desktop, false);
  await expect(
    page.getByText('An interactive app is available. Turn on MCP Apps to use it.'),
  ).toBeVisible();
  await expect(page.locator(panel)).toHaveCount(0);
  expect(await trace()).toBe('inspect\n');
});

async function isolation(app: ElectronApplication, frame: Frame) {
  expect(frame.url()).toMatch(/^koda-frame:\/\/[0-9a-f]{32}\/$/);
  expect(
    await frame.evaluate(() => [origin, typeof RTCPeerConnection, typeof window.koda]),
  ).toEqual(['null', 'undefined', 'undefined']);
  expect(
    await frame.evaluate(async () => {
      const mic = await navigator.permissions.query({ name: 'microphone' });
      const camera = await navigator.permissions.query({ name: 'camera' });
      return [mic.state, camera.state];
    }),
  ).toEqual(['denied', 'denied']);
  const policy = await frame.evaluate(async () => {
    const violation = new Promise<string>((resolve) =>
      addEventListener('securitypolicyviolation', (e) => resolve(e.originalPolicy), { once: true }),
    );
    try {
      await fetch('https://127.0.0.1/');
      return 'unexpected success';
    } catch {
      return violation;
    }
  });
  expect(policy).toContain('connect-src https://allowed.test;');
  // Observe the actual Electron decision. A failed request alone could mean an unregistered URL.
  const denied = await app.evaluate(({ BrowserWindow }, url) => {
    const contents = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith('app://koda/'),
    )?.webContents;
    const child = contents?.mainFrame.frames.find((f) => f.url === url);
    if (!contents || !child) throw new Error('Missing widget document');
    return new Promise<boolean>((resolve, reject) => {
      contents.once('will-frame-navigate', (event) =>
        resolve(!event.isMainFrame && event.defaultPrevented && event.frame === child),
      );
      child.executeJavaScript("location.href='koda-frame://'+'d'.repeat(32)+'/'").catch(reject);
    });
  }, frame.url());
  expect(denied).toBe(true);
}

test('L15 AC 17: the SDK app in the conversation requires a new gesture and live authority for each save', async ({
  desktop,
}) => {
  const { page, app, id, trace, runId } = await inspectWidget(desktop, true);
  const widget = page.locator(panel);
  await expect(widget).toHaveAttribute('sandbox', 'allow-scripts');
  const child = widget.contentFrame();
  await expect(child.getByText('SDK widget')).toBeVisible();
  const frame = await (await widget.elementHandle()).contentFrame();
  if (!frame) throw new Error('Missing MCP frame');
  await isolation(app, frame);
  const first = frame.url();
  await page.reload();
  await expect(widget).toHaveAttribute('src', /^koda-frame:\/\/[0-9a-f]{32}\/$/);
  await expect(widget).not.toHaveAttribute('src', first);
  await expect(child.locator('#initial')).toHaveText('mcp.app_gesture_required');
  await child.getByRole('button', { name: 'Review link' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: /Open this app/ });
  await expect(dialog).toContainText('https://allowed.test/details');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(child.locator('#link')).toHaveText('cancelled');
  await child.getByRole('button', { name: 'Foreign' }).press('Enter');
  await expect(child.locator('#foreign')).toHaveText('Tool call failed');
  const hold = child.getByRole('button', { name: 'Hold' });
  await hold.focus();
  await page.keyboard.down('Space');
  await expect(child.locator('#down')).toHaveText('Tool call failed');
  await page.keyboard.down('Space');
  await expect(child.locator('#repeat')).not.toBeEmpty();
  await page.keyboard.up('Space');
  await expect(child.locator('#up')).not.toBeEmpty();
  expect(await child.locator('#up').textContent()).toBe('mcp.app_gesture_required');
  expect(await child.locator('#repeat').textContent()).toBe('mcp.app_gesture_required');
  const button = child.getByRole('button', { name: 'Save' });
  await button.press('Enter');
  await expect(child.locator('#replay')).toHaveText('mcp.app_gesture_required');
  const action = await pending(app, save);
  expect(action).toMatchObject({
    runId,
    blocking: false,
    reasonCodes: expect.arrayContaining(['tainted_sensitive']),
  });
  expect(await trace()).toBe('inspect\nread\n');
  await rpc(app, 'approvals.answer', { approvalId: action.id, answer: 'allow-once' });
  await expect(child.locator('#save')).toContainText('Saved widget');
  await button.press('Enter');
  const stale = await pending(app, save);
  await rpc(app, 'mcp.stop', { id });
  await expect(page.getByText('This interactive app is unavailable.')).toBeVisible(poll);
  await expect(widget).toHaveCount(0);
  await expect(page.getByRole('main').getByText('Inspection complete.')).toBeVisible(poll);
  expect(await rpc(app, 'approvals.get', { approvalId: stale.id })).toMatchObject({
    state: 'cancelled',
  });
  await page.reload();
  await expect(page.getByText('This interactive app is unavailable.')).toBeVisible(poll);
  await expect(widget).toHaveCount(0);
  expect(await trace()).toBe('inspect\nread\nsave\n');
});
