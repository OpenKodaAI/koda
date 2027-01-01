import type { Client } from './client';
import { bytes, fail } from './protocol';

export async function download(c: Client, url: URL) {
  return c.pool.slot(c.t, c.signal, async () => {
    c.check();
    const auth = await c.d.authorize(c.t, c.signal);
    const signal = AbortSignal.any([auth.signal, c.signal]);
    c.check();
    signal.throwIfAborted();
    try {
      const r = await c.d.transport.send(
        new Request(url, { signal, redirect: 'manual', credentials: 'omit' }),
        {
          kind: 'integration',
          origins: [url.origin],
          ...(url.origin === c.root.origin && c.root.enterprise
            ? { configuredOrigin: url.origin }
            : {}),
        },
      );
      if (r.redirected || r.status !== 200) {
        await r.body?.cancel();
        fail();
      }
      const data = await bytes(r, 10485760);
      c.check();
      signal.throwIfAborted();
      return auth.clean(data);
    } catch {
      fail(signal.aborted ? 'rpc.cancelled' : 'forge.unavailable');
    }
  });
}
export async function logDownload(c: Client, location: string) {
  const u = URL.parse(location);
  if (
    !u ||
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.hash ||
    (u.port && u.origin !== c.root.origin)
  )
    fail('forge.log_unavailable');
  const github =
    c.gh &&
    (u.hostname.endsWith('.blob.core.windows.net') ||
      u.hostname.endsWith('.actions.githubusercontent.com'));
  if (!github && u.origin !== c.root.origin) fail('forge.log_unavailable');
  return download(c, u);
}
