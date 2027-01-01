import { expect, it } from 'vitest';
import type { GuardedFetch } from '../../provider-net';
import { linkReader } from './knowledge';

/** What a link that answers without the page means for the job (L13 §4.3, L22 §2.1). */

const read = (status: number) =>
  linkReader(() => ({ fetch: async () => ({ status }) }) as unknown as GuardedFetch)({
    url: 'https://example.com/page',
    signal: AbortSignal.timeout(1_000),
  });

it.each([404, 410])('L13 §4.3: a page that answers %i is gone, which no retry changes', (status) =>
  expect(read(status)).rejects.toMatchObject({
    code: 'knowledge.location_missing',
    retryable: false,
  }),
);
it.each([401, 403])('L13 §4.3: a page that answers %i needs access, not a retry', (status) =>
  expect(read(status)).rejects.toMatchObject({
    code: 'knowledge.source_unavailable',
    retryable: false,
  }),
);
it.each([429, 500, 503])('a server that answers %i is tried again and is not offline', (status) =>
  expect(read(status)).rejects.toMatchObject({
    code: 'net.unreachable',
    retryable: true,
    detail: `status ${status}`,
  }),
);
