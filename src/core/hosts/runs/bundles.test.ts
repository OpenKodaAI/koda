import { expect, it, vi } from 'vitest';
import { runBundle } from '@koda/contracts/link/bundle-fixture';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { canonicalJson } from '../../kernel';
import { createBundles } from './bundles';
import type { HostRunRow } from './rows';

/** How big a bundle may be is known before anything goes to the host (L24b §5.15). */
it.each([
  [0, true],
  [1, false],
])('L24b AC 109: with %i bytes over 4 MiB it is kept: %s', async (over, kept) => {
  const bundle = runBundle();
  const env = Array.from({ length: 128 }, (_, i) => ({
    key: `K${String(i)}`,
    value: 'x'.repeat(32_768),
  }));
  const sized = () => canonicalJson({ ...bundle, tools: { ...bundle.tools, env } }).length;
  while (sized() > LINK_LIMITS.bundleBytes + over) {
    const last = env.at(-1)!;
    const less = sized() - LINK_LIMITS.bundleBytes - over;
    if (less >= last.value.length) env.pop();
    else last.value = last.value.slice(less);
  }
  expect(sized()).toBe(LINK_LIMITS.bundleBytes + over);
  const put = vi.fn(() => Promise.resolve({}));
  const { of } = createBundles(
    {
      db: {
        conn: {
          prepare: () => ({ get: () => ({ mirror_of: null }), pluck: () => ({ all: () => [] }) }),
        },
      } as never,
      files: { carried: () => [], shows: () => false } as never,
      blobs: { put, info: () => undefined } as never,
      bundles: {
        build: () => Promise.resolve({ ...bundle, tools: { ...bundle.tools, env } }),
        credentials: () => Promise.resolve({ values: [], missing: false }),
      },
    },
    () => Promise.resolve(),
  );
  const row = { run_id: 'run_1', host_id: 'hst_1', session_id: 'ses_1', bundle_sha256: null };
  const made = of({ ...row, input_json: {} } as unknown as HostRunRow);
  if (kept) await made;
  else await expect(made).rejects.toMatchObject({ code: 'host.bundle_too_large' });
  expect(put).toHaveBeenCalledTimes(kept ? 1 : 0);
});
