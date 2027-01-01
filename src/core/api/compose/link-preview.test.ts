import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  startConnectProxy,
  startTlsUpstream,
  TEST_TLS,
  type TlsUpstream,
  type ConnectProxy,
} from '../../../../test/fake-provider-http';
import { seedSession } from '../../db/testing';
import { createInProcessClient, openTestCore } from '../testing';

const PAGE = 'https://' + TEST_TLS.host;
const PUBLIC = '93.184.216.34';
const requests: string[] = [];
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
  'base64',
);
let onImage: (() => void) | undefined;
let page: TlsUpstream;
let proxy: ConnectProxy;
let app: ReturnType<typeof openTestCore>;

beforeEach(async () => {
  requests.length = 0;
  onImage = undefined;
  page = await startTlsUpstream((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/private') {
      res.writeHead(302, { Location: 'http://internal.example/pixel' });
      res.end();
    } else if (req.url === '/tracking') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<meta property="og:image" content="/img/first?track=one">');
    } else if (req.url?.startsWith('/img/first')) {
      res.writeHead(302, { Location: '/img/logo.png?track=two' });
      res.end();
    } else if (req.url === '/logo.png' || req.url?.startsWith('/img/logo.png')) {
      onImage?.();
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(png);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<title>Research &amp; reports</title><meta property="og:image" content="/logo.png"><link rel="icon" href="/logo.png">',
      );
    }
  });
  proxy = await startConnectProxy('tunnel', page.port);
  app = openTestCore({}, undefined, {
    ports: {
      network: {
        testPreviewCa: TEST_TLS.cert,
        resolver: (host) => Promise.resolve([host === 'internal.example' ? '10.0.0.5' : PUBLIC]),
        proxy: { httpsProxy: proxy.url },
      },
    },
  });
});

afterEach(async () => {
  await app.close();
  await proxy.close();
  await page.close();
});

it('L03 AC 14: a requested link preview grants neither the host nor its Open Graph image', async () => {
  const api = createInProcessClient(app.core);
  const url = PAGE + '/story';
  const result = await api.links.preview({ url });
  expect(result.value).toEqual({
    url,
    title: 'Research & reports',
    site: TEST_TLS.host,
    remoteImage: { url: PAGE + '/logo.png', host: TEST_TLS.host },
  });
  expect(requests).toEqual(['/story']);
  expect(proxy.connects).toContain(PUBLIC + ':443');
  expect((await api.media.listHosts({})).items.map((item) => item.host)).not.toContain(
    TEST_TLS.host,
  );
  await api.media.addHost({ host: TEST_TLS.host });
  const { value } = await api.links.preview({ url });
  expect(value.image).toMatch(/^koda-blob:\/\/blb_/);
  expect(value.favicon).toBe(value.image);
  expect(value.remoteImage).toBeUndefined();
  expect(requests).toEqual(['/story', '/story', '/logo.png']);
  expect(
    app.core.db.conn
      .prepare("select count(*) from blob_refs where owner_kind='link_preview'")
      .pluck()
      .get(),
  ).toBe(1);
});

it('L03 AC 16: DNS and redirect checks precede the proxy connection on every preview hop', async () => {
  const api = createInProcessClient(app.core);
  await expect(api.links.preview({ url: 'http://internal.example/start' })).rejects.toMatchObject({
    code: 'net.ssrf_blocked',
  });
  expect(proxy.connects).toEqual([]);
  await expect(api.links.preview({ url: PAGE + '/private' })).rejects.toMatchObject({
    code: 'net.ssrf_blocked',
  });
  expect(requests).toEqual(['/private']);
  expect(proxy.connects).toEqual([PUBLIC + ':443']);
});

it('L03 AC 14: default grants strip queries at the image and each redirect and keep path scope', async () => {
  const api = createInProcessClient(app.core);
  app.core.db.write((tx) =>
    tx.conn
      .prepare(
        "insert into media_allowlist(host, source, path_prefix, added_at) values (?, 'default', '/img/', 0)",
      )
      .run(TEST_TLS.host),
  );
  const url = PAGE + '/tracking';
  expect((await api.links.preview({ url })).value.image).toMatch(/^koda-blob:/);
  expect(requests).toEqual(['/tracking', '/img/first', '/img/logo.png']);
  const { value } = await api.links.preview({ url: PAGE + '/story' });
  expect(value.remoteImage?.url).toBe(PAGE + '/logo.png');
  expect(requests.slice(3)).toEqual(['/story']);
  await api.media.addHost({ host: TEST_TLS.host });
  await api.links.preview({ url });
  expect(requests.slice(4)).toEqual([
    '/tracking',
    '/img/first?track=one',
    '/img/logo.png?track=two',
  ]);
});

it('L03 AC 14: clicking a page does not opt a tainted session into its images', async () => {
  const api = createInProcessClient(app.core);
  const { sessionId, conversationId } = seedSession(app.core.db, app.ids);
  const messageId = app.ids.next('msg');
  app.core.db.write((tx) => {
    tx.conn
      .prepare(
        "insert into messages (id, conversation_id, session_id, ord, author_kind, status, blocks, text, first_seq, last_seq, created_at, updated_at) values (?, ?, ?, 1, 'user', 'complete', '[]', 'site', 1, 1, 0, 0)",
      )
      .run(messageId, conversationId, sessionId);
  });
  const url = PAGE + '/story';
  await api.media.addHost({ host: TEST_TLS.host });
  expect((await api.links.preview({ url, messageId })).value.image).toMatch(/^koda-blob:/);
  onImage = () =>
    app.core.db.write((tx) =>
      tx.conn
        .prepare(
          "insert into session_taint(session_id, state, exposed_at, tainted_at, sources) values (?, 'tainted', 0, 0, '[]')",
        )
        .run(sessionId),
    );
  for (const id of [messageId, messageId, app.ids.next('msg')]) {
    const { value } = await api.links.preview({ url, messageId: id });
    expect(value.title).toBe('Research & reports');
    expect(value.remoteImage?.url).toBe(PAGE + '/logo.png');
    expect(value.image).toBeUndefined();
    expect(value.favicon).toBeUndefined();
  }
  expect(requests).toEqual(['/story', '/logo.png', '/story', '/logo.png', '/story', '/story']);
});
