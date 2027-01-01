import { setImmediate as turn } from 'node:timers/promises';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { pinnedStream } from './placement';

it('keeps the error of a wrong file for a reader that comes late', async () => {
  const pinned = pinnedStream({ size: 1, sha256: 'a'.repeat(64) }, () => undefined);
  Readable.from([Buffer.from('x')]).pipe(pinned);
  // An upload opens its file on the host first. Nobody listens until then.
  await turn();
  await turn();
  await expect(pinned.toArray()).rejects.toMatchObject({ code: 'host.install_failed' });
});
