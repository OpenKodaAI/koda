import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

const open = (page: Page, query = '') => page.goto(`/${query}#/settings/hosts`);
const TEXT = {
  en: { compare: 'Compare keys', add: 'Add host', details: 'Details of mac-mini' },
  'pt-BR': {
    compare: 'Comparar chaves',
    add: 'Adicionar host',
    details: 'Detalhes de mac-mini',
  },
};
/** A phone shows the section alone, so it has to fit without the bar of the sections. */
const tooWide = (page: Page) =>
  page.getByRole('main').evaluate((main) => {
    main.style.width = '390px';
    return main.scrollWidth - main.clientWidth;
  });
/** A dialog of a phone: inside the window, and nothing in it is cut. */
async function fits(page: Page) {
  const dialog = page.getByRole('dialog');
  const box = await dialog.boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
}

test.describe('Settings → Hosts', () => {
  test('a host is added with the keyboard, shows its key first and connects after it', async ({
    page,
  }) => {
    await open(page);
    await page.getByRole('button', { name: 'Add host' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add host' });
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('builder');
    await dialog.getByRole('textbox', { name: 'Address' }).fill('builder.example.com');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Connect builder' }).click();
    const ask = page.getByRole('dialog', { name: 'Is this builder?' });
    await expect(ask.getByText(/^SHA256:/)).toBeVisible();
    await ask.getByRole('button', { name: 'Trust and connect' }).click();
    await expect(page.getByRole('listitem', { name: 'builder' }).getByText('online')).toBeVisible();
  });

  test('a port of the host opens here and closes with the connection', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Details of mac-mini' }).click();
    const host = page.getByRole('listitem', { name: 'mac-mini' });
    await host.getByRole('textbox', { name: 'Port on the host' }).fill('3000');
    await page.keyboard.press('Enter');
    await expect(host.getByText(/^on port \d+ of this computer$/)).toBeVisible();
  });

  test('Koda is put on a host, and each step shows', async ({ page }) => {
    await open(page);
    const row = page.getByRole('listitem', { name: 'koda-cloud-1' });
    await row.getByRole('button', { name: 'More actions for koda-cloud-1' }).press('Enter');
    await page.getByRole('menuitem', { name: 'Edit and test' }).press('Enter');
    const modes = page.getByRole('radiogroup', { name: 'How Koda works there' });
    await modes.getByRole('radio', { name: /Over SSH only/ }).focus();
    // The group takes the arrow only while the key is down.
    await page.keyboard.press('ArrowDown', { delay: 60 });
    await expect(modes.getByRole('radio', { name: /Koda on the host/ })).toBeChecked();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await row.getByRole('button', { name: 'Details of koda-cloud-1' }).press('Enter');
    const card = row.getByRole('region', { name: 'Koda on this host' });
    await expect(card.getByText('Connect the host first.')).toBeVisible();
    await row.getByRole('button', { name: 'Connect koda-cloud-1' }).press('Enter');
    const install = card.getByRole('button', { name: 'Install Koda' });
    await expect(install).toBeEnabled();
    await install.press('Enter');
    await expect(card.getByRole('progressbar', { name: 'Downloading' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
    await expect(card.getByText('Koda runs on this host.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Set up again' })).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('a new conversation can run on a host', async ({ page }) => {
    await page.goto('/#/home');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New chat on a host' }).click();
    const dialog = page.getByRole('dialog', { name: 'New chat on a host' });
    await dialog.getByRole('combobox', { name: 'Run on' }).click();
    await page.getByRole('option', { name: /mac-mini/ }).click();
    await dialog.getByRole('button', { name: 'Start chat' }).click();
    await expect(page).toHaveURL(/#\/chat\//);
  });
});

const CHAT = {
  en: {
    ...{ create: 'Create', item: 'New chat on a host', runOn: 'Run on', start: 'Start chat' },
    ...{ agent: 'Agent', ask: /Ask anything/, off: 'Disconnect mac-mini' },
    ...{ away: /^mac-mini is not connected\./, waits: 'Waiting for mac-mini', connect: 'Connect' },
  },
  'pt-BR': {
    ...{ create: 'Criar', item: 'Nova conversa em um host', runOn: 'Executar em' },
    ...{ start: 'Começar conversa', agent: 'Agente', ask: /Pergunte/ },
    ...{ off: 'Desconectar mac-mini', away: /^mac-mini não está conectado\./ },
    ...{ waits: 'Aguardando mac-mini', connect: 'Conectar' },
  },
};
for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: a chat whose host is away, in ${theme}, ${lang}`, async ({ page }) => {
      const text = CHAT[lang];
      await page.goto(`/?theme=${theme}&lang=${lang}#/home`);
      await page.getByRole('button', { name: text.create, exact: true }).click();
      await page.getByRole('menuitem', { name: text.item }).click();
      const dialog = page.getByRole('dialog', { name: text.item });
      await dialog.getByRole('combobox', { name: text.runOn }).click();
      await page.getByRole('option', { name: /mac-mini/ }).click();
      await dialog.getByRole('combobox', { name: text.agent }).click();
      await page.getByRole('option', { name: /Juno/ }).click();
      await dialog.getByRole('button', { name: text.start }).click();
      const box = page.getByRole('textbox', { name: text.ask });
      await box.fill('First');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('article').nth(1)).toBeVisible();

      const chat = page.url();
      await page.evaluate(() => (location.hash = '#/settings/hosts'));
      await page.getByRole('button', { name: text.off }).click();
      await page.evaluate((url) => (location.hash = new URL(url).hash), chat);
      await expect(page.getByText(text.away)).toBeVisible();
      await box.fill('Second');
      await page.keyboard.press('Enter');
      await expect(page.getByText(text.waits)).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);

      await page.getByRole('button', { name: text.connect, exact: true }).click();
      await expect(page.getByText(text.away)).toBeHidden();
      await expect(page.getByText(text.waits)).toBeHidden();
      await expect(page.getByText('Second')).toBeVisible();
    });

const ASK = {
  en: {
    ...{ more: 'More actions for mac-mini', edit: 'Edit and test', save: 'Save changes' },
    ...{ address: 'Address', changed: 'The key of mac-mini changed', trust: 'Trust the new key' },
    ...{ stay: 'Do not connect', asks: 'mac-mini asks you', send: 'Send' },
  },
  'pt-BR': {
    ...{ more: 'Mais ações para mac-mini', edit: 'Editar e testar', save: 'Salvar alterações' },
    ...{
      address: 'Endereço',
      changed: 'A chave de mac-mini mudou',
      trust: 'Confiar na nova chave',
    },
    ...{ stay: 'Não conectar', asks: 'mac-mini pergunta a você', send: 'Enviar' },
  },
};
for (const lang of ['en', 'pt-BR'] as const)
  test(`axe: a host asks in the conversation that connects it, ${lang}`, async ({ page }) => {
    const text = { ...CHAT[lang], ...ASK[lang] };
    await page.goto(`/?lang=${lang}#/home`);
    await page.getByRole('button', { name: text.create, exact: true }).click();
    await page.getByRole('menuitem', { name: text.item }).click();
    const start = page.getByRole('dialog', { name: text.item });
    await start.getByRole('combobox', { name: text.runOn }).click();
    await page.getByRole('option', { name: /mac-mini/ }).click();
    await start.getByRole('combobox', { name: text.agent }).click();
    await page.getByRole('option', { name: /Juno/ }).click();
    await start.getByRole('button', { name: text.start }).click();
    await page.getByRole('textbox', { name: text.ask }).fill('First');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('article').nth(1)).toBeVisible();

    // The host moves to a machine that has another key and wants a code.
    const chat = page.url();
    await page.evaluate(() => (location.hash = '#/settings/hosts'));
    await page.getByRole('button', { name: text.off }).click();
    await page.getByRole('button', { name: text.more }).press('Enter');
    await page.getByRole('menuitem', { name: text.edit }).press('Enter');
    const edit = page.getByRole('dialog');
    await edit.getByRole('textbox', { name: text.address }).fill('code.mac-mini.local');
    await edit.getByRole('button', { name: text.save }).click();
    await expect(edit).toBeHidden();
    await page.evaluate((url) => (location.hash = new URL(url).hash), chat);

    const connect = page.getByRole('button', { name: text.connect, exact: true });
    await connect.press('Enter');
    const key = page.getByRole('dialog', { name: text.changed });
    await expect(key.getByText(/^SHA256:/)).toHaveCount(2);
    await expect(key.getByRole('button', { name: text.trust })).not.toBeFocused();
    expect(await blockingViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    expect(await blockingViolations(page)).toEqual([]);
    await key.getByRole('button', { name: text.stay }).press('Enter');
    await expect(key).toBeHidden();
    await expect(connect).toBeFocused();

    await page.keyboard.press('Enter');
    await key.getByRole('button', { name: text.trust }).press('Enter');
    const asks = page.getByRole('dialog', { name: text.asks });
    await asks.getByRole('textbox').fill('123456');
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(await blockingViolations(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(asks).toBeHidden();
    await expect(page.getByText(text.away)).toBeHidden();
  });

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: hosts, a changed key and a new host in ${theme}, ${lang}`, async ({ page }) => {
      const text = TEXT[lang];
      await open(page, `?theme=${theme}&lang=${lang}`);
      await page.getByRole('button', { name: text.details }).click();
      expect(await blockingViolations(page)).toEqual([]);
      await page.getByRole('button', { name: text.compare }).click();
      await expect(page.getByRole('dialog').getByText(/^SHA256:/)).toHaveCount(2);
      expect(await blockingViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: text.add }).click();
      await expect(page.getByRole('dialog').getByRole('textbox').first()).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: text.compare }).click();
      await fits(page);
      await page.keyboard.press('Escape');
      expect(await tooWide(page)).toBeLessThanOrEqual(0);
    });

const ALONE = {
  en: {
    ...{
      details: 'Details of mac-mini',
      start: 'Let it run on its own',
      agree: /^I understand and/,
    },
    ...{ never: 'Never', on: 'Turn on', off: 'Turn off', orphan: /^I understand that/ },
    ...{ devices: /^Let my devices/, edit: 'Change' },
  },
  'pt-BR': {
    ...{ details: 'Detalhes de mac-mini', start: 'Deixar funcionar sozinho', agree: /^Entendo e/ },
    ...{ never: 'Nunca', on: 'Ligar', off: 'Desligar', orphan: /^Entendo que/ },
    ...{ devices: /^Deixar meus dispositivos/, edit: 'Alterar' },
  },
};
for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: a host that runs on its own in ${theme}, ${lang}`, async ({ page }) => {
      const text = ALONE[lang];
      await open(page, `?theme=${theme}&lang=${lang}`);
      await page.getByRole('button', { name: text.details }).click();
      await page.getByRole('button', { name: text.start }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('checkbox', { name: text.never, exact: true }).click();
      await dialog.getByRole('checkbox', { name: text.devices }).click();
      await dialog.getByRole('button', { name: text.on, exact: true }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await dialog.getByRole('checkbox', { name: text.agree }).click();
      await dialog.getByRole('checkbox', { name: text.orphan }).click();
      await dialog.getByRole('button', { name: text.on, exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('button', { name: text.edit, exact: true })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await page.getByRole('button', { name: text.off, exact: true }).click();
      await fits(page);
      expect(await blockingViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      expect(await tooWide(page)).toBeLessThanOrEqual(0);
    });

const WIPE = {
  en: { ask: 'Delete all data', left: /^Data is still on win-build/, save: 'Save this list' },
  'pt-BR': {
    ...{ ask: 'Apagar tudo', left: /^Ainda há dados em win-build/ },
    ...{ save: 'Salvar esta lista' },
  },
};
for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const)
    test(`axe: what stays on hosts after the deletion in ${theme}, ${lang}`, async ({ page }) => {
      const text = WIPE[lang];
      await page.goto(`/?theme=${theme}&lang=${lang}#/settings/privacy`);
      await page.getByRole('button', { name: text.ask }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText(text.left)).toBeVisible();
      const saved = page.waitForEvent('download');
      await dialog.getByRole('button', { name: text.save }).click();
      expect((await saved).suggestedFilename()).toBe('koda-hosts.txt');
      expect(await blockingViolations(page)).toEqual([]);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
    });
