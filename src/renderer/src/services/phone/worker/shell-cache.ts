/**
 * The files of the shell that the service worker keeps (L24 §5.8, §6): exactly the ones of its own
 * build, read once when it is installed. Nothing that the Core says ever goes in.
 */
export interface ShellCacheDeps {
  caches: CacheStorage;
  /** `koda:<place>:shell:`. All rooms of a relay share one storage. */
  prefix: string;
  buildId: string;
  files: readonly string[];
  scope: string;
  fetch(request: Request): Promise<Response>;
}

/** `/pair` is the start page, too, with a code behind the `#`. */
const START = new Set(['', 'pair', 'index.html']);

export function createShellCache(deps: ShellCacheDeps) {
  const name = `${deps.prefix}${deps.buildId}`;
  const urls = new Set(deps.files.map((file) => new URL(file, deps.scope).href));
  const start = new URL('index.html', deps.scope).href;

  /** The file of the shell that answers this address, or undefined for everything else. */
  function fileFor(address: string): string | undefined {
    const url = new URL(address);
    const plain = url.origin + url.pathname;
    if (!plain.startsWith(deps.scope)) return undefined;
    if (START.has(plain.slice(deps.scope.length))) return start;
    return urls.has(plain) ? plain : undefined;
  }
  return {
    fileFor,
    async install(): Promise<void> {
      const cache = await deps.caches.open(name);
      // `reload` goes past the cache of the browser, which may hold the page of the build before.
      await Promise.all(
        [...urls].map(async (url) => {
          const answer = await deps.fetch(new Request(url, { cache: 'reload' }));
          if (!answer.ok) throw new Error(`shell ${answer.status.toString()}`);
          await cache.put(url, answer);
        }),
      );
    },
    /** The shells of the builds before this one, at this place only. */
    async sweep(): Promise<void> {
      const old = (await deps.caches.keys()).filter(
        (key) => key.startsWith(deps.prefix) && key !== name,
      );
      await Promise.all(old.map((key) => deps.caches.delete(key)));
    },
    async answer(request: Request): Promise<Response | undefined> {
      const file = request.method === 'GET' ? fileFor(request.url) : undefined;
      if (file === undefined) return undefined;
      const cache = await deps.caches.open(name);
      return (await cache.match(file)) ?? deps.fetch(request);
    },
    /** Whether `answer` has something to say, without waiting for it. */
    owns: (request: Request) => request.method === 'GET' && fileFor(request.url) !== undefined,
  };
}
