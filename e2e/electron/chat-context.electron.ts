import { realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { attachmentState } from './attachment-state';
import { test } from './desktop';
import { defaultRoutes, OLLAMA_TAGS } from '../../test/fake-provider-http';
import { mainWindow, rpc } from './launch';
import { createNativeChat, navigateToChat } from './native-chat';

const translations = {
  en: {
    placeholder: /^Message Rhea/,
    add: 'Add files and more',
    pick: /Upload file/,
    remove: 'Remove ',
    send: 'Send',
    dictation: 'Dictate',
    voice: 'Speak instead of typing',
    local: /^Use on this computer \(/,
    plan: 'Plan the next message only',
    cancelPlan: 'Cancel plan mode',
    model: 'Model',
    switchLabel: 'Switch the model for this conversation',
    unknown: 'Choose an available model from the list.',
    commandOnly: 'Run this command on its own.',
    usage: /of context used/,
  },
  'pt-BR': {
    placeholder: /^Mensagem para Rhea/,
    add: 'Adicionar arquivos e mais',
    pick: /Enviar arquivo/,
    remove: 'Remover ',
    send: 'Enviar',
    dictation: 'Ditar',
    voice: 'Fale em vez de digitar',
    local: /^Usar neste computador \(/,
    plan: 'Planejar só a próxima mensagem',
    cancelPlan: 'Cancelar modo de planejamento',
    model: 'Modelo',
    switchLabel: 'Trocar o modelo desta conversa',
    unknown: 'Escolha um modelo disponível na lista.',
    commandOnly: 'Execute este comando separadamente.',
    usage: /do contexto em uso/,
  },
};
type Labels = (typeof translations)['en'];

async function pickFiles(app: ElectronApplication, page: Page, labels: Labels, files: string[]) {
  await app.evaluate(({ dialog }, filePaths) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { filePaths, canceled: false };
    };
  }, files);
  await page.getByRole('button', { name: labels.add }).click();
  await page.getByRole('menuitem', { name: labels.pick }).click();
}

type Chat = Awaited<ReturnType<typeof createNativeChat>>;
type Composer = Awaited<ReturnType<typeof navigateToChat>>;

async function commands(
  app: ElectronApplication,
  page: Page,
  composer: Composer,
  labels: Labels,
  chat: Chat,
) {
  await composer.fill('/');
  await page.getByRole('option', { name: /^\/plan\b/ }).click();
  await expect(composer).toHaveValue('/plan ');
  await composer.press('Enter');
  await expect(page.getByText(labels.plan, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: labels.cancelPlan }).click();
  await expect(page.getByText(labels.plan, { exact: true })).toBeHidden();

  await composer.fill('/model not-available');
  await composer.press('Enter');
  await expect(page.getByText(labels.unknown, { exact: true })).toBeVisible();
  await expect(composer).toHaveValue('/model not-available');
  const next = chat.models.find((m) => m.id !== chat.modelId);
  if (!next) throw new Error('Missing second local model');
  await composer.fill('/mod');
  await expect(page.getByRole('option', { name: new RegExp(labels.switchLabel) })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await composer.press('Tab');
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('/model ');
  await composer.fill('/model ' + next.slug);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect
    .poll(
      async () =>
        (
          await rpc<{ conversation: { modelId: string | null } }>(app, 'conversations.get', {
            id: chat.conversationId,
          })
        ).conversation.modelId,
    )
    .toBe(next.id);
  await expect(page.getByRole('combobox', { name: labels.model, exact: true })).toContainText(
    next.name,
  );
}

for (const [locale, labels] of Object.entries(translations)) {
  test(`L07 §9 and L14 §9: switch models, release unused grants and hydrate the sent attachment (${locale})`, async ({
    desktop,
  }) => {
    const alt = {
      ...OLLAMA_TAGS.models[0]!,
      name: 'fake-secondary:latest',
      model: 'fake-secondary:latest',
      digest: 'sha256:1',
    };
    const server = await desktop.provider([
      (request) =>
        request.method === 'GET' && request.path === '/api/tags'
          ? { status: 200, json: { models: [...OLLAMA_TAGS.models, alt] } }
          : undefined,
      ...defaultRoutes,
    ]);
    const app = await desktop.launch({ provider: server });
    const page = await mainWindow(app);
    const chat = await createNativeChat(app, desktop, server);
    const { conversationId } = chat;
    const reduced = locale === 'pt-BR';
    const theme = reduced ? 'dark' : 'light';
    await rpc(app, 'settings.set', { key: 'locale', value: locale });
    await rpc(app, 'settings.set', { key: 'theme', value: theme });
    await rpc(app, 'settings.set', { key: 'reduceMotion', value: reduced });
    await page.reload();
    const composer = await navigateToChat(page, conversationId, labels.placeholder);
    const root = page.locator('html');
    await expect(root).toHaveAttribute('lang', locale);
    await expect(root).toHaveAttribute('data-theme', theme);
    await expect(root).toHaveAttribute('data-motion', reduced ? 'reduced' : 'full');
    // Without a way to transcribe, the microphone says what is missing and opens no other page.
    await page.getByRole('button', { name: labels.dictation }).click();
    const voice = page.getByRole('dialog', { name: labels.voice });
    await expect(voice.getByRole('button', { name: labels.local })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(voice).toHaveCount(0);
    await commands(app, page, composer, labels, chat);
    const counts = () => attachmentState(desktop.dataDir);
    expect(counts()).toEqual({ pending: 0, uploads: 0, attachments: 0 });

    const keep = 'field-notes.txt',
      omit = 'unused-notes.txt';
    const body = 'Local recording notes for this conversation.';
    const files = [keep, omit].map((name) => join(desktop.homeDir, name));
    writeFileSync(files[0]!, body);
    writeFileSync(files[1]!, 'Temporary notes.');
    await pickFiles(app, page, labels, files);
    await expect.poll(counts).toEqual({ pending: 2, uploads: 2, attachments: 0 });
    await page.getByRole('button', { name: labels.remove + omit }).click();
    await expect.poll(counts).toEqual({ pending: 1, uploads: 1, attachments: 0 });
    const staged = page.getByRole('button', { name: labels.remove + keep });
    await composer.fill('/clear');
    await composer.press('Enter');
    await expect(page.getByText(labels.commandOnly, { exact: true })).toBeVisible();
    await expect(composer).toHaveValue('/clear');
    await expect(staged).toBeVisible();
    expect(counts()).toEqual({ pending: 1, uploads: 1, attachments: 0 });

    await composer.fill('');
    await page.getByRole('button', { name: labels.send, exact: true }).click();
    await expect(staged).toBeHidden();
    await expect(page.getByRole('main').getByText('ok', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: labels.usage })).toBeVisible();
    await expect.poll(counts).toEqual({ pending: 0, uploads: 0, attachments: 1 });
    const messages = await rpc<{
      items: { attachments?: { name: string; sizeBytes: number }[] }[];
    }>(app, 'messages.list', { conversationId });
    const refs = messages.items.flatMap((row) => row.attachments ?? []);
    expect(refs).toMatchObject([{ name: keep, sizeBytes: Buffer.byteLength(body) }]);
    expect(refs[0]).not.toHaveProperty('uploadId');
    const attachment = page.getByRole('button', { name: /field-notes\.txt/ });
    await expect(attachment).toBeVisible();
    await page.reload();
    await navigateToChat(page, conversationId, labels.placeholder);
    await attachment.click();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    expect(counts()).toEqual({ pending: 0, uploads: 0, attachments: 1 });
  });
}

test('L25 §3.1: find an artifact by its body and open its current viewer', async ({ desktop }) => {
  const server = await desktop.provider([...defaultRoutes]);
  const app = await desktop.launch({ provider: server });
  const page = await mainWindow(app);
  const { conversationId, agentId, outputDir } = await createNativeChat(app, desktop, server);
  await navigateToChat(page, conversationId);
  const name = 'review-notes.md';
  expect(realpathSync(outputDir).startsWith(realpathSync(desktop.homeDir) + sep)).toBe(true);
  const path = join(outputDir, name);
  writeFileSync(path, '# Reviewed notes\n\nThe lighthouse is a useful landmark.');
  const {
    value: { id },
  } = await rpc<{ value: { id: string } }>(app, 'artifacts.track', { agentId, path });
  await expect
    .poll(async () => {
      const { groups } = await rpc<{ groups: { items: { entityId: string }[] }[] }>(
        app,
        'search.query',
        { q: 'lighthouse', scope: 'artifacts' },
      );
      return groups.flatMap((group) => group.items.map((hit) => hit.entityId));
    })
    .toContain(id);
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('dialog', { name: 'Search' });
  await search.getByRole('combobox', { name: 'Search' }).fill('lighthouse');
  const hit = search.getByRole('option', { name: /review-notes/ });
  await expect(hit.locator('mark')).toHaveText('lighthouse');
  await hit.click();
  await expect(page).toHaveURL(new RegExp('artifact=' + id));
  await expect(page.getByRole('dialog').getByText(/useful landmark/)).toBeVisible();
});
