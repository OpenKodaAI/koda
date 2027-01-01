import type { BrowserContext } from 'playwright-core';
import { pageFailed } from './errors';

/**
 * No page reads or writes the clipboard by itself (L23 §5.9, R5192). With a window it is the one of
 * the person, so a page could take what they copied elsewhere. Only the two permissions of the
 * clipboard are denied: `grantPermissions([])` of the library would deny every one there is. The
 * browser forgets the answer with the session that gave it, so this one stays open with the browser.
 */
export async function closeClipboard(context: BrowserContext): Promise<void> {
  const session = await context.browser()?.newBrowserCDPSession();
  if (!session) throw pageFailed('launch');
  for (const name of ['clipboard-read', 'clipboard-write'])
    await session.send('Browser.setPermission', { permission: { name }, setting: 'denied' });
}
