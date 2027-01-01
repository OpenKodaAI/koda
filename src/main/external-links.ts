import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';

/**
 * The window-open handler of every Koda window (L01 §7, L03 §5.12): a link the page tries to open
 * goes to the OS only when it passes the external-URL allow-list for `link`; the window itself
 * never opens anything.
 */
export function openWindowLink(url: string, open: (url: string) => void): { action: 'deny' } {
  if (isOpenableExternalUrl(url, 'link')) open(url);
  return { action: 'deny' };
}
