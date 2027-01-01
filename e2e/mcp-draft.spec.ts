import { test } from './fixtures';
import { prepareMcpDraft } from './fixtures/mcp-draft';

test.use({ transport: 'mock', reducedMotion: 'reduce' });

test('L15 §5.13.1: review a prompt and resource together in an unsent draft', async ({ page }) => {
  await page.goto('/?lang=en#/chat/dm-nova');
  const box = page.getByRole('textbox', { name: /Message Nova/ });
  await prepareMcpDraft(page, box, {
    server: 'filesystem',
    prompt: 'Summary',
    topicRequired: false,
    resource: 'README',
    file: 'resource.txt',
    result: 'Summarize shipments.',
  });
});
