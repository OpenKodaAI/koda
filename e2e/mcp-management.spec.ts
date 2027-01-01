import { expect, test } from './fixtures';

test.use({ transport: 'mock', reducedMotion: 'reduce' });

test('L15 AC 22, 43: test once, consent to a saved server and approve its preview', async ({
  page,
}) => {
  await page.goto('/?lang=en#/integrations');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Add MCP server').press('Enter');
  const dialog = page.getByRole('dialog');
  await button('Fill in by hand').click();
  await dialog.getByLabel('Name', { exact: true }).fill('fixture-review');
  await dialog.getByLabel('Command', { exact: true }).fill('fixture-server');
  await button('Test connection').click();
  await button('Allow one test').click();
  await expect(dialog.getByText(/Connected ·/)).toBeVisible();
  await button('Add server').click();
  await expect(dialog).toBeHidden();
  await page.getByLabel('Search apps and MCP servers').fill('fixture-review');
  await button('Review').click();
  await button('Allow this configuration').click();
  await button('Preview tools').click();
  const names = dialog.getByRole('strong').filter({ hasText: /^(read|write)_document$/ });
  await expect(names).toHaveText(['read_document', 'write_document']);
  await dialog.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(dialog.getByText('Approved', { exact: true })).toHaveCount(2);
  await expect(names).toHaveText(['read_document', 'write_document']);
  await page.keyboard.press('Escape');
  await button('fixture-review log').click();
  await expect(page.getByRole('dialog', { name: /Log · fixture-review/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('L16 AC 16: a batched review without owned servers does not open sign-in', async ({
  page,
}) => {
  await page.goto('/?lang=en#/integrations?review=github&keep=1');
  const review = page.getByRole('dialog', { name: 'Review' });
  await expect(review).toContainText('No MCP servers for this integration.');
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(page).toHaveURL(/#\/integrations\?keep=1$/);
});

test('L15 AC 5: a direct inbox link opens just the named server and dismisses once', async ({
  page,
}) => {
  const filesystemId = 'mcp_01JM0CK0000000000056ZJ3WAJ';
  await page.goto('/?lang=en#/integrations?mcp=' + filesystemId + '&keep=1');
  const review = page.getByRole('dialog', { name: 'Review' });
  await expect(review.getByText('filesystem', { exact: true })).toBeVisible();
  await expect(review.getByRole('strong').filter({ hasText: /^read_file$/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(page).toHaveURL(/#\/integrations\?keep=1$/);
});
