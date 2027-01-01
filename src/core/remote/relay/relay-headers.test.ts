import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as relay from '../../../../packages/relay/src/headers';
import { WEBHOOK_HEADERS } from '../../../../packages/relay/src/webhook-headers';
import * as core from '../headers';

/** The relay is a program of its own, so it has its own copy of two lists. They stay the same. */

it('L24 §5.8: the relay sends the headers of the Core with the same shell', () => {
  expect(relay.SHELL_CSP).toBe(core.SHELL_CSP);
  expect(relay.FRAME_PAGE_CSP).toBe(core.FRAME_PAGE_CSP);
  for (const path of [undefined, '/', '/pair', '/sw.js', '/assets/app-1.js', '/frame.html'])
    expect(relay.answerHeaders(path), path).toEqual(
      core.answerHeaders({ secure: true, ...(path === undefined ? {} : { path }) }),
    );
});

it('L24 §5.8.1: the relay hands on every header that a webhook is checked with', () => {
  const read = ['../../work/listener/schemes.ts', '../../work/intake/schemes.ts'].flatMap((file) =>
    [...readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/'([a-z]+(?:-[a-z\d]+)+)'/g)]
      .map(([, name]) => name ?? '')
      .filter((name) => name !== 'gmail-pubsub'),
  );
  // The rule finds them, or this would compare nothing.
  expect(read).toEqual(
    expect.arrayContaining(['koda-signature', 'linear-delivery', 'x-atlassian-webhook-identifier']),
  );
  expect(read.filter((name) => !WEBHOOK_HEADERS.includes(name))).toEqual([]);
});
