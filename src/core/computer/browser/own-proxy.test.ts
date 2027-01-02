import type { BrowserContext } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { usesListener } from './own-proxy';

const said = (error: unknown) => Promise.reject(error as Error);
const late = () => Object.assign(new Error('Timeout 1ms exceeded.'), { name: 'TimeoutError' });

/** A browser whose first page gets this, and a listener that was asked or not. */
function start(goto: () => Promise<string>, { asked = false, closed = false } = {}) {
  const page = {
    goto: () => goto().then((text) => ({ text: () => Promise.resolve(text) })),
    isClosed: () => closed,
    close: () => Promise.resolve(),
  };
  const context = { newPage: () => Promise.resolve(page) } as unknown as BrowserContext;
  const proof = () => ({ url: 'http://koda-1.invalid/', answer: 'mine', asked: () => asked });
  return usesListener(context, { proof });
}

describe('L23 §5.1, R5224: the proof of the proxy', () => {
  it('lets a browser go on that got the answer of its listener', async () => {
    await expect(start(() => Promise.resolve('mine'), { asked: true })).resolves.toBeUndefined();
  });

  it.each([
    ['another answer', () => Promise.resolve('the proxy of somebody else')],
    ['a name that nobody knows', () => said(new Error('net::ERR_NAME_NOT_RESOLVED at http://x/'))],
    ['a proxy that is not there', () => said(new Error('net::ERR_PROXY_CONNECTION_FAILED'))],
  ])('speaks of another proxy after %s', async (_what, goto) => {
    await expect(start(goto)).rejects.toMatchObject({
      messageRef: { params: { reason: 'proxy' } },
    });
  });

  it.each([
    ['a computer that is too slow', late, {}],
    ['a browser that ended', () => new Error('Target closed'), { closed: true }],
    ['an answer that got lost', () => new Error('net::ERR_ABORTED'), { asked: true }],
  ])('does not use the browser after %s, and says nothing of a proxy', async (_what, made, how) => {
    await expect(start(() => said(made()), how)).rejects.toMatchObject({
      code: 'browser.page_failed',
      messageRef: { params: { reason: 'launch' } },
    });
  });
});
