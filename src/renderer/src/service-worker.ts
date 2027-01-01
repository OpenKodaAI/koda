import { indexedDbKeep } from '@/services/phone/keep';
import { nameAt, placeOf } from '@/services/phone/place';
import { TAKE_OVER } from '@/services/phone/shell-update';
import { localeOf, noticeOf } from '@/services/phone/worker/notice';
import { createShellCache } from '@/services/phone/worker/shell-cache';
import en from '@/shared/i18n/locales/en.json';
import ptBR from '@/shared/i18n/locales/pt-BR.json';

/**
 * The service worker of the phone's app (L24 §5.8, §5.10): the files of its build, and the
 * notification of a push. It is a program of its own (`scripts/vite-koda-pwa.ts`).
 */

/** What this file uses of a worker. The library of types for workers collides with the page's. */
interface Extendable extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface Events {
  install: Extendable;
  activate: Extendable;
  message: MessageEvent<unknown>;
  fetch: Extendable & { request: Request; respondWith(answer: Promise<Response>): void };
  push: Extendable & { data: { json(): unknown } | null };
  notificationclick: Extendable & { notification: Notification };
}
interface Page {
  url: string;
  focus(): Promise<Page>;
  postMessage(message: unknown): void;
}
interface Worker {
  registration: ServiceWorkerRegistration;
  clients: {
    claim(): Promise<void>;
    matchAll(options: { type: 'window' }): Promise<Page[]>;
    openWindow(url: string): Promise<unknown>;
  };
  skipWaiting(): Promise<void>;
  addEventListener<K extends keyof Events>(type: K, listener: (event: Events[K]) => void): void;
}

const words = { en, 'pt-BR': ptBR };
const worker = globalThis as unknown as Worker;
const { scope } = worker.registration;
const place = placeOf(new URL(scope));
const shell = createShellCache({
  caches,
  prefix: nameAt(place, 'shell:'),
  buildId: __KODA_BUILD_ID__,
  files: __KODA_SHELL_FILES__,
  scope,
  fetch: (request) => fetch(request),
});

worker.addEventListener('install', (event) => event.waitUntil(shell.install()));
worker.addEventListener('activate', (event) =>
  event.waitUntil(shell.sweep().then(() => worker.clients.claim())),
);
worker.addEventListener('message', ({ data }) => {
  if (data === TAKE_OVER) void worker.skipWaiting();
});
worker.addEventListener('fetch', (event) => {
  if (!shell.owns(event.request)) return;
  event.respondWith(shell.answer(event.request).then((answer) => answer ?? fetch(event.request)));
});

async function notify(data: unknown): Promise<void> {
  const kept = await indexedDbKeep(nameAt(place, 'phone'))
    .get('locale')
    .catch(() => undefined);
  const { title, tag, href } = noticeOf(data, words[localeOf(kept, navigator.language)]);
  await worker.registration.showNotification(title, { tag, data: href, icon: './icon-192.png' });
}
worker.addEventListener('push', (event) => {
  let data: unknown;
  try {
    data = event.data?.json();
  } catch {
    // A message that is no JSON still has to show something, or the browser takes the right away.
  }
  event.waitUntil(notify(data));
});

async function open(href: string): Promise<void> {
  const pages = await worker.clients.matchAll({ type: 'window' });
  const page = pages.find(({ url }) => url.startsWith(scope));
  if (!page) return void (await worker.clients.openWindow(`${scope}#${href}`));
  await page.focus();
  page.postMessage({ open: href });
}
worker.addEventListener('notificationclick', (event) => {
  const { notification } = event;
  notification.close();
  const href: unknown = notification.data;
  event.waitUntil(open(typeof href === 'string' ? href : '/inbox'));
});
