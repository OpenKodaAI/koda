import type { ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { toolWorld, type ToolWorld } from '../tools/browser-fixture';
import { installedChromium } from './chromium-fixture';
import { documentsOf } from './document-start';

/** R5233: whoever has the answer of the page knows whether the page goes on to another document. */
const executable = installedChromium();

describe.skipIf(executable === null)('a page that leaves', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
    w.sites['shop.test/slow'] = (_: unknown, reply: ServerResponse) =>
      void realClock.setTimer(400, () => reply.setHeader('content-type', 'text/html').end('there'));
    w.sites['shop.test/none'] = (_: unknown, reply: ServerResponse) =>
      void realClock.setTimer(400, () => reply.writeHead(204).end());
    w.sites['shop.test/'] =
      '<form action="/slow"><button>Go</button></form><iframe name=f></iframe>';
    await w.call('browser_open', { url: 'http://shop.test/' });
  });
  afterEach(() => w.close());
  const leaving = () => documentsOf(w.page())?.leaving() ?? null;

  it.each([
    ['a form', `document.forms[0].submit()`, 'http://shop.test/slow?'],
    ['a script', `location.href = '/slow'`, 'http://shop.test/slow'],
    ['an answer without a document', `location.href = '/none'`, 'http://shop.test/'],
  ])('is known at once and until the document is there: %s', async (_, work, address) => {
    expect(leaving()).toBeNull();
    await w.page().evaluate(`void (${work})`);
    expect(w.page().url()).toBe('http://shop.test/');
    const wait = leaving();
    expect(wait).not.toBeNull();
    await wait;
    await expect.poll(() => w.page().url()).toBe(address);
    expect(leaving()).toBeNull();
  });

  it.each([
    ['another frame', `document.querySelector('iframe').src = '/slow'`],
    ['a new part of the address', `location.hash = 'x'`],
  ])('is not said of %s', async (_, work) => {
    await w.page().evaluate(`void (${work})`);
    expect(leaving()).toBeNull();
  });
});
