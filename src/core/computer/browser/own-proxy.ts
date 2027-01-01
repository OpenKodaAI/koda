import type { BrowserContext } from 'playwright-core';
import type { BrowserListener } from '../../egress-proxy';
import { pageFailed } from './errors';

const PROOF_MS = 10_000;

/**
 * Whether the browser really goes out through the listener of Koda (R5224). A policy of the computer
 * for Chrome or Edge wins over the switches of the start, and then neither the address rule nor the
 * kill switch would hold. So the browser asks for one address that only the listener can answer,
 * before any page of an agent exists.
 */
export async function usesListener(
  context: BrowserContext,
  listener: Pick<BrowserListener, 'proof'>,
): Promise<void> {
  const { url, answer, asked } = listener.proof();
  const page = await context.newPage();
  const said = await page
    .goto(url, { timeout: PROOF_MS })
    .then((response) => response?.text())
    .catch(() => undefined);
  const lost = page.isClosed();
  await page.close().catch(() => undefined);
  if (said === answer) return;
  // It came here, or the browser ended: that is no word about another proxy.
  throw pageFailed(asked() || lost ? 'launch' : 'proxy');
}
