import { X509Certificate, createHash } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { TEST_TLS } from '../../test/fake-provider-http';

/** What the person does with the phone in one hand and the computer in front of them. */

const spki = new X509Certificate(TEST_TLS.cert).publicKey.export({ type: 'spki', format: 'der' });

/**
 * The name leads to this computer, and the test CA counts for exactly its key. The rest of TLS stays
 * on: a service worker does not start on a page whose certificate was only waved through.
 */
export const CHROMIUM_ARGS = [
  // Nothing of these tests leaves this computer, also not through its proxy.
  '--no-proxy-server',
  `--host-resolver-rules=MAP ${TEST_TLS.host} 127.0.0.1, MAP * ~NOTFOUND`,
  `--ignore-certificate-errors-spki-list=${createHash('sha256').update(spki).digest('base64')}`,
];

export const SCOPES = ['read', 'chat', 'approve'] as const;
type Scope = Parameters<KodaClient['remote']['pairing']['start']>[0]['scopes'][number];

export interface PairOptions {
  scopes?: readonly Scope[];
  /** While both screens show the digits. */
  meanwhile?: (page: Page) => Promise<void>;
}

/** Opens the address of the code as the camera does, compares the digits and says yes. */
export async function pair(page: Page, desktop: KodaClient, options: PairOptions = {}) {
  const scopes = [...(options.scopes ?? SCOPES)] as Scope[];
  const { pairing } = desktop.remote;
  const { value: code } = await pairing.start({ scopes });
  // The error of the browser would print the code.
  await page.goto(code.url).catch(() => {
    throw new Error('the address of the code did not open');
  });
  const digits = page.getByRole('status', { name: 'Digits to compare' });
  await expect(digits).toHaveText(/^\d{6}$/);
  // The code is a secret for five minutes, and the address bar is no place for it.
  expect(page.url()).not.toContain('t=');
  const shown = await digits.textContent();
  for await (const frame of await pairing.result({ pairingId: code.pairingId })) {
    if (frame.type !== 'items') continue;
    const claimed = frame.items.find(({ state }) => state === 'claimed');
    if (!claimed) continue;
    expect(claimed.sas).toBe(shown);
    break;
  }
  await options.meanwhile?.(page);
  const { value: device } = await pairing.approve({
    ...{ pairingId: code.pairingId, sasConfirmed: true, scopes, expiresInDays: 90 },
  });
  await ready(page);
  return device;
}

/** The conversations, in the navigation at the thumb. A conversation itself has an arrow instead. */
export const sidebarButton = (page: Page) =>
  page.getByRole('button', { name: /^(Chats|Conversas)$/ });

/** The menu of the person: to sign out, notifications, the face or the finger. */
export async function openAccount(page: Page): Promise<void> {
  await goTo(page, '/home');
  await page.getByRole('button', { name: /^(More|Mais)$/ }).click();
  await page.getByRole('button', { name: /^(Account|Conta)/ }).click();
}

/** The app is there and talks to the Core. */
export async function ready(page: Page): Promise<void> {
  await expect(page.getByRole('main', { name: /^(Page|Página)$/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('Reconnecting to Koda')).toHaveCount(0);
}

export async function say(page: Page, conversationId: string, text: string): Promise<void> {
  await goTo(page, `/chat/${conversationId}`);
  const composer = page.getByPlaceholder(/^Message /);
  await composer.fill(text);
  await composer.press('Enter');
}

/** Inside the app, without a new page. */
export async function goTo(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => void (location.hash = next), `#${route}`);
}

/** The face or the finger of a phone that always says yes. */
export async function authenticator(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      ...{ protocol: 'ctap2', transport: 'internal', hasResidentKey: true },
      ...{ hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    },
  });
}

/** Every value that this origin keeps in IndexedDB, by the name of its database. */
export const keptBy = (page: Page) =>
  page.evaluate(async () => {
    const all: Record<string, Record<string, unknown>> = {};
    for (const { name = '' } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open(name);
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
      });
      const store = db.transaction('kept').objectStore('kept');
      const read = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve) => (request.onsuccess = () => resolve(request.result)));
      const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
      all[name] = Object.fromEntries(keys.map((key, at) => [String(key), values[at] as unknown]));
      db.close();
    }
    return all;
  });
