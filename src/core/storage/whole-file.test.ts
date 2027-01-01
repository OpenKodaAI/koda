import { expect, it } from 'vitest';
import type { ReaderPool } from '../db';
import { integrityRead } from './reads';
import { createWholeFile } from './whole-file';

it('L27 B23: a copy of the whole database does not hold a quit', async () => {
  const stop = new AbortController();
  // A thread that is in the middle of a statement answers only to the end of its caller.
  const read = ((_definition, _input, options) =>
    new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('left')));
    })) as ReaderPool['read'];
  const wholeFile = createWholeFile({ conn: {} as never }, { read }, stop.signal);
  const work = wholeFile(integrityRead, { full: true });
  stop.abort();
  await expect(work).rejects.toThrow('left');
});
