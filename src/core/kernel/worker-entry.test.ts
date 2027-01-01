import { it, expect } from 'vitest';
import { workerEntry } from './worker-entry';

it.each(['core.js', 'chunks/runtime-abc.js', 'chunks/runtime-abc.js?test'])(
  'L01 §5 resolves main entries for %s on Windows and POSIX',
  (entry) => {
    for (const base of ['file:///C:/Koda%20Desktop/out/main/', 'file:///tmp/project/out/main/']) {
      const href = workerEntry(base + entry, 'worker.ts', 'upload-worker.js').href;
      expect(href).toBe(base + 'upload-worker.js');
    }
  },
);
it('selects the source worker relative to a test module', () => {
  expect(
    workerEntry('file:///core/uploads/media.ts?v=2', 'worker.ts', 'upload-worker.js').href,
  ).toBe('file:///core/uploads/worker.ts');
});
