import { blockingViolations } from './axe';
import { expect, test, type Page } from './fixtures';

/** The screens of R5557: a closed vault, what an import turned off, the logs, and a folder. */
const TEXT = {
  en: {
    ...{ locked: 'Unlock the vault', passphrase: 'Passphrase', unlock: 'Unlock', later: 'Later' },
    ...{ unreadable: 'Koda cannot read the vault', report: 'Imported. Check what was turned off' },
    ...{ log: 'Security log', open: 'Open', protection: 'How the vault is protected' },
    ...{ folder: 'Trust this folder?' },
  },
  'pt-BR': {
    ...{ locked: 'Desbloqueie o cofre', passphrase: 'Frase secreta', unlock: 'Desbloquear' },
    ...{ later: 'Depois', unreadable: 'O Koda não consegue ler o cofre' },
    ...{ report: 'Importado. Confira o que foi desligado', log: 'Registro de segurança' },
    ...{ open: 'Abrir', protection: 'Como o cofre é protegido', folder: 'Confiar nesta pasta?' },
  },
};
const PASSPHRASE = 'correct horse battery';

/** A dialog on a narrow window: inside it, and nothing is cut. */
async function fits(page: Page, name: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole('dialog', { name });
  const box = await dialog.boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('a locked vault is opened with the keyboard alone', async ({ page }) => {
  await page.goto('/?vault=locked#/home');
  const dialog = page.getByRole('dialog', { name: TEXT.en.locked });
  await expect(dialog.getByLabel(TEXT.en.passphrase)).toBeFocused();
  await page.keyboard.type('not this one at all');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByLabel(TEXT.en.passphrase)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(PASSPHRASE);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('The vault is locked. Agents cannot use saved keys.')).toBeHidden();
});

for (const theme of ['light', 'dark'])
  for (const lang of ['en', 'pt-BR'] as const) {
    const text = TEXT[lang];
    const at = (query: string, route: string) => `/?theme=${theme}&lang=${lang}${query}#${route}`;

    test(`axe: a closed vault in ${theme}, ${lang}`, async ({ page }) => {
      await page.goto(at('&vault=unreadable', '/home'));
      await expect(page.getByRole('dialog', { name: text.unreadable })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await fits(page, text.unreadable);

      await page.goto('about:blank');
      await page.goto(at('&vault=locked', '/home'));
      const dialog = page.getByRole('dialog', { name: text.locked });
      await dialog.getByLabel(text.passphrase).fill('not this one at all');
      await dialog.getByRole('button', { name: text.unlock, exact: true }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await fits(page, text.locked);
      await dialog.getByRole('button', { name: text.later }).click();
      await expect(dialog).toBeHidden();
      expect(await blockingViolations(page)).toEqual([]);
    });

    test(`axe: what an import turned off, and the logs, in ${theme}, ${lang}`, async ({ page }) => {
      await page.goto(at('&imported=1', '/settings/privacy'));
      const report = page.getByRole('dialog', { name: text.report });
      await expect(report).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await fits(page, text.report);
      await page.keyboard.press('Escape');
      await expect(report).toBeHidden();
      expect(await blockingViolations(page)).toEqual([]);

      const row = (id: string) => page.locator(`[data-setting="${id}"]`);
      await row('securityLog').getByRole('button', { name: text.open }).click();
      await expect(page.getByRole('dialog', { name: text.log })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await fits(page, text.log);
      await page.keyboard.press('Escape');

      await row('vaultProtection').getByRole('button').click();
      await expect(page.getByRole('dialog', { name: text.protection })).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await fits(page, text.protection);
    });
  }
