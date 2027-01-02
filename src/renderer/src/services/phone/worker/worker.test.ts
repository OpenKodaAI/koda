import { expect, it } from 'vitest';
import { localeOf, noticeOf } from './notice';
import { createShellCache } from './shell-cache';

const words = {
  pwa: { needs_you: 'Koda needs you' },
  inbox: {
    asks: '{{agent}} asks',
    long: '{{agent}} asks: {{title}}',
    run: '{{agent}} wants to run {{title}}',
    run_any: '{{agent}} wants to run a command',
    of: '{{a}} of {{b}}',
  },
};

it('L24 §5.10: a notification has the key and the agent, and never more than the push had', () => {
  const push = { itemId: 'inb_1', titleKey: 'inbox.long', titleParams: { agent: 'Rune' } };
  expect(noticeOf({ ...push, href: '/chat/1' }, words)).toEqual({
    title: 'Rune asks',
    tag: 'inb_1',
    href: '/chat/1',
  });
  // A request says what kind of thing is asked, and never which (L25 §5.2.2).
  expect(noticeOf({ ...push, titleKey: 'inbox.run' }, words).title).toBe(
    'Rune wants to run a command',
  );
  for (const odd of [
    undefined,
    'x',
    {},
    { titleKey: 'inbox.of' },
    { titleKey: 'constructor.name' },
  ])
    expect(noticeOf(odd, words)).toMatchObject({ title: 'Koda needs you', href: '/inbox' });
  expect([localeOf('pt-BR', 'en'), localeOf(undefined, 'pt-PT'), localeOf('x', 'de')]).toEqual([
    'pt-BR',
    'pt-BR',
    'en',
  ]);
});

/** `CacheStorage` of one origin. */
function memoryCaches() {
  const all = new Map<string, Map<string, Response>>();
  const open = (name: string) => {
    const cache = all.get(name) ?? new Map<string, Response>();
    all.set(name, cache);
    return Promise.resolve({
      put: (url: string, answer: Response) => Promise.resolve(void cache.set(url, answer)),
      match: (url: string) => Promise.resolve(cache.get(url)),
    });
  };
  const caches = {
    open,
    keys: () => Promise.resolve([...all.keys()]),
    delete: (name: string) => Promise.resolve(all.delete(name)),
  };
  return { all, caches: caches as unknown as CacheStorage };
}
const scope = 'https://relay.test/r/room/';

it('L24 §5.8: keeps the files of its build and answers for nothing else', async () => {
  const { all, caches } = memoryCaches();
  const asked: string[] = [];
  const shell = (buildId: string) =>
    createShellCache({
      caches,
      prefix: 'koda:room:shell:',
      buildId,
      files: ['index.html', 'assets/app.js'],
      scope,
      fetch: ({ url }) => {
        asked.push(url);
        return Promise.resolve(new Response(buildId));
      },
    });
  const one = shell('1');
  await one.install();
  await caches.open('koda:other:shell:1');
  expect([...(all.get('koda:room:shell:1')?.keys() ?? [])]).toEqual([
    `${scope}index.html`,
    `${scope}assets/app.js`,
  ]);
  asked.length = 0;
  const text = async (path: string) =>
    (await one.answer(new Request(new URL(path, scope))))?.text();
  expect(await text('')).toBe('1');
  expect(one.fileFor(`${scope}pair#v=1`)).toBe(`${scope}index.html`);
  expect(asked).toEqual([]);
  // Another room, the API, a file of nobody, a request that changes something.
  for (const url of ['https://relay.test/r/other/', `${scope}rpc`, `${scope}x.js`])
    expect(one.owns(new Request(url)), url).toBe(false);
  expect(one.owns(new Request(scope, { method: 'POST' }))).toBe(false);

  await shell('2').install();
  await shell('2').sweep();
  expect([...all.keys()].sort()).toEqual(['koda:other:shell:1', 'koda:room:shell:2']);
});
