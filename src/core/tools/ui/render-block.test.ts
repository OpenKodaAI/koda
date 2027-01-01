import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MessageBlockSchema } from '@koda/contracts/entities/message-blocks';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import {
  createMediaAllowlist,
  type GuardedConsumer,
  type GuardedFetch,
  type GuardedResponse,
} from '../../provider-net';
import type { Workspace, WorkspaceFile } from '../../workspace';
import { createBlockMedia } from './block-media';
import { createLinkPreviews } from './link-preview';
import { renderBlockTool } from './render-block';
import { registered } from './spec';
import { fakeCtx } from './testing';

function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}

let t: MigratedTestDb;
let requests: { consumer: GuardedConsumer; url: string }[];
let pages: Map<string, { contentType: string; body: Uint8Array }>;

const guarded: GuardedFetch = {
  fetch(consumer, url) {
    requests.push({ consumer, url });
    const page = pages.get(url);
    if (!page) return Promise.reject(new KodaError('net.ssrf_blocked'));
    const response: GuardedResponse = {
      url,
      status: 200,
      headers: new Headers(),
      contentType: page.contentType,
      body: page.body,
      notModified: false,
      loopback: false,
    };
    return Promise.resolve(response);
  },
};

const stored = new Map<string, string>();
const blobs = {
  put(source: Uint8Array | NodeJS.ReadableStream, _owner: unknown, options?: { mime?: string }) {
    if (!(source instanceof Uint8Array)) throw new Error('bytes only in this fake');
    const id = `blb_${createHash('sha256').update(source).digest('hex')}`;
    stored.set(id, options?.mime ?? '');
    return Promise.resolve({ id, sizeBytes: source.byteLength });
  },
  addRef: () => undefined,
  info: () => undefined,
  resolve: () => undefined,
};

/** A workspace rooted at `/proj`: a path outside it is refused as the real one does (L09 §5.9). */
const files = new Map<string, Uint8Array>([['/proj/shot.png', png(64, 32)]]);
const workspace: Pick<Workspace, 'read' | 'write' | 'trash' | 'listListeningPorts'> = {
  read(path) {
    const full = path.startsWith('/') ? path : `/proj/${path}`;
    if (!full.startsWith('/proj/')) return Promise.reject(new KodaError('guardrail.outside_scope'));
    const bytes = files.get(full);
    const file: WorkspaceFile | null = bytes
      ? { path: full, bytes, mode: 0o644, sha256: '' }
      : null;
    return Promise.resolve(file);
  },
  write: () => Promise.reject(new Error('unused')),
  trash: () => Promise.reject(new Error('unused')),
  listListeningPorts: () => Promise.resolve([]),
};

function tool() {
  const allowlist = createMediaAllowlist(t.db);
  const media = createBlockMedia({ guarded, allowlist, blobs, workspace: () => workspace });
  const previews = createLinkPreviews({ guarded, allowlist, media });
  return renderBlockTool({ media, previews, agentExists: (id) => id === 'agt_1' });
}

beforeEach(() => {
  t = migratedTestDb();
  requests = [];
  pages = new Map();
  t.db.write((tx) =>
    tx.conn
      .prepare(
        "insert into media_allowlist (host, source, added_at) values ('img.example.com', 'user', 0)",
      )
      .run(),
  );
});
afterEach(() => t.close());

const chart = (values: number[]) => ({
  block: {
    type: 'chart',
    title: 'Spend',
    chart: 'bar',
    series: [{ name: 'A', values }],
    labels: ['Mon', 'Tue', 'Wed'],
  },
});

async function run(input: unknown, taint: 'clean' | 'tainted' = 'clean') {
  const spec = tool();
  const ctx = fakeCtx({ taint });
  const result = await spec.execute(spec.input.parse(input), ctx);
  return { result, blocks: ctx.blocks };
}

describe('render_block (L08 §5.10, §5.11)', () => {
  it('L08 AC 14: rejects a javascript: href', async () => {
    const input = {
      block: {
        type: 'list',
        items: [{ id: 'a', title: 'A', action: { label: 'Go', href: 'javascript:alert(1)' } }],
      },
    };
    await expect(run(input)).rejects.toMatchObject({ code: 'tool.invalid_href' });
    const ok = {
      block: {
        ...input.block,
        items: [{ id: 'a', title: 'A', action: { label: 'Go', href: '/agents/agt_1' } }],
      },
    };
    await expect(run(ok)).resolves.toMatchObject({ result: { output: { ok: true } } });
  });

  it('L08 AC 14: rejects a chart whose series length differs from its labels', async () => {
    await expect(run(chart([1, 2]))).rejects.toMatchObject({ code: 'tool.invalid_block' });
    const { blocks } = await run(chart([1, 2, 3]));
    expect(MessageBlockSchema.parse(blocks[0])).toMatchObject({ type: 'chart' });
  });

  it('L08 AC 14: rejects an images source outside scope; one in scope is stored as a blob', async () => {
    const outside = { block: { type: 'images', images: [{ source: '/etc/passwd', alt: 'x' }] } };
    await expect(run(outside)).rejects.toMatchObject({ code: 'guardrail.outside_scope' });
    const inside = { block: { type: 'images', images: [{ source: 'shot.png', alt: 'Shot' }] } };
    const { blocks } = await run(inside);
    const block = MessageBlockSchema.parse(blocks[0]);
    expect(block).toMatchObject({
      type: 'images',
      images: [
        { src: expect.stringMatching(/^koda-blob:\/\/blb_[0-9a-f]{64}$/), width: 64, height: 32 },
      ],
    });
    expect(requests).toEqual([]);
  });

  it('L08 AC 14: a remote image on an allow-listed host in an untainted session renders from koda-blob://', async () => {
    pages.set('https://img.example.com/a.png', { contentType: 'image/png', body: png(10, 20) });
    const input = {
      block: { type: 'images', images: [{ source: 'https://img.example.com/a.png', alt: 'A' }] },
    };
    const { blocks } = await run(input);
    expect(requests).toEqual([{ consumer: 'image-proxy', url: 'https://img.example.com/a.png' }]);
    expect(MessageBlockSchema.parse(blocks[0])).toMatchObject({
      images: [{ src: expect.stringMatching(/^koda-blob:\/\//), width: 10, height: 20 }],
    });
  });

  it('L08 AC 14 / L03 §5.10: a remote image on another host, or in a tainted session, makes no Core request and stays as the click-to-load placeholder', async () => {
    pages.set('https://img.example.com/a.png', { contentType: 'image/png', body: png(10, 20) });
    const other = {
      block: { type: 'images', images: [{ source: 'https://cdn.other.test/a.png', alt: 'A' }] },
    };
    const { blocks } = await run(other);
    expect(requests).toEqual([]);
    const placeholder = {
      type: 'images',
      images: [
        {
          id: 'img_0',
          src: 'data:,',
          remote: { url: 'https://cdn.other.test/a.png', host: 'cdn.other.test' },
          alt: 'A',
          width: 0,
          height: 0,
        },
      ],
    };
    expect(blocks[0]).toEqual(placeholder);
    expect(MessageBlockSchema.parse(blocks[0])).toEqual(placeholder);
    const allowed = {
      block: { type: 'images', images: [{ source: 'https://img.example.com/a.png', alt: 'A' }] },
    };
    const tainted = await run(allowed, 'tainted');
    expect(requests).toEqual([]);
    expect(tainted.blocks[0]).toMatchObject({
      images: [{ remote: { host: 'img.example.com' } }],
    });
  });

  it('L08 AC 14: a block naming a remote URL is class network (denied in plan mode); others are inert', () => {
    const spec = registered(tool());
    const parse = (input: unknown) => {
      const parsed = spec.parse(input);
      if (!parsed.success) throw new Error(parsed.issues.join());
      return parsed.data;
    };
    expect(spec.classes(parse({ block: { type: 'link', url: 'https://a.test/' } }))).toEqual([
      'network',
    ]);
    expect(
      spec.classes(
        parse({ block: { type: 'images', images: [{ source: 'https://a.test/x.png', alt: '' }] } }),
      ),
    ).toEqual(['network']);
    expect(spec.classes(parse(chart([1, 2, 3])))).toEqual([]);
    // A local source is a file read (adv-m3 tools #19): class read, decided like read_file.
    expect(
      spec.classes(parse({ block: { type: 'images', images: [{ source: 'shot.png', alt: '' }] } })),
    ).toEqual(['read']);
    expect(spec.classes(parse({ block: { type: 'file', source: '/proj/.env' } }))).toEqual([
      'read',
    ]);
  });

  it('adv-m3 tools #19: local sources resolve through the scope; a blob of another session is refused', async () => {
    const resolved: string[] = [];
    const allowlist = createMediaAllowlist(t.db);
    const media = createBlockMedia({
      guarded,
      allowlist,
      blobs,
      workspace: () => workspace,
      resolve: (source) => {
        resolved.push(source);
        return Promise.resolve(`/proj/${source}`);
      },
      blobOfSession: () => false,
    });
    const ctx = fakeCtx();
    await media.file('shot.png', ctx);
    expect(resolved).toEqual(['shot.png']);
    const blob = `blb_${'a'.repeat(64)}`;
    await expect(media.localImage(blob, ctx)).rejects.toMatchObject({ code: 'tool.invalid_block' });
  });

  it('L03 AC 14: an unapproved Open Graph image remains a placeholder without a network request', async () => {
    const url = 'https://img.example.com/news';
    const image = 'https://photos.example/cover';
    pages.set(url, {
      contentType: 'text/html',
      body: new TextEncoder().encode('<meta property="og:image" content="' + image + '">'),
    });
    const { blocks } = await run({ block: { type: 'link', url } });
    expect(requests).toEqual([{ consumer: 'block-resolve', url }]);
    expect(MessageBlockSchema.parse(blocks[0])).toMatchObject({
      remoteImage: { url: image, host: 'photos.example' },
    });
  });

  it('link previews resolve only for allow-listed hosts; other links keep the bare URL', async () => {
    const html =
      '<html><head><meta property="og:title" content="Hello &amp; welcome"><title>x</title></head></html>';
    pages.set('https://img.example.com/page', {
      contentType: 'text/html',
      body: new TextEncoder().encode(html),
    });
    const { blocks } = await run({
      block: {
        type: 'links',
        urls: ['https://img.example.com/page', 'https://news.other.test/story'],
      },
    });
    expect(requests).toEqual([{ consumer: 'block-resolve', url: 'https://img.example.com/page' }]);
    expect(MessageBlockSchema.parse(blocks[0])).toEqual({
      type: 'links',
      links: [
        { url: 'https://img.example.com/page', site: 'img.example.com', title: 'Hello & welcome' },
        {
          url: 'https://news.other.test/story',
          site: 'news.other.test',
          title: 'https://news.other.test/story',
        },
      ],
    });
  });

  it('refuses an agent visual for an agent that does not exist and a ragged table', async () => {
    const card = (agentId: string) => ({
      block: {
        type: 'cards',
        layout: 'grid',
        cards: [{ id: 'c', title: 'C', visual: { kind: 'agent', agentId } }],
      },
    });
    await expect(run(card('agt_9'))).rejects.toMatchObject({ code: 'tool.invalid_block' });
    await expect(run(card('agt_1'))).resolves.toBeDefined();
    const table = { block: { type: 'table', columns: ['a', 'b'], rows: [['1', '2'], ['3']] } };
    await expect(run(table)).rejects.toMatchObject({ code: 'tool.invalid_block' });
  });

  it('L08 AC 14: a file block cannot open a blob identifier as an unclassified local path', async () => {
    const source = `blb_${'a'.repeat(64)}`;
    files.set(`/proj/${source}`, png(64, 32));
    try {
      await expect(run({ block: { type: 'file', source } })).rejects.toMatchObject({
        code: 'tool.invalid_block',
      });
    } finally {
      files.delete(`/proj/${source}`);
    }
  });

  it('a file block reports name, size and type of a file in scope', async () => {
    const { blocks } = await run({ block: { type: 'file', source: 'shot.png' } });
    expect(MessageBlockSchema.parse(blocks[0])).toMatchObject({
      type: 'file',
      name: 'shot.png',
      sizeBytes: 33,
      mime: 'image/png',
      blobId: expect.stringMatching(/^blb_/),
    });
  });

  it('a file whose name claims a picture is kept as bytes without that type', async () => {
    files.set('/proj/fake.png', new TextEncoder().encode('<script>'));
    try {
      const { blocks } = await run({ block: { type: 'file', source: 'fake.png' } });
      const { blobId } = MessageBlockSchema.parse(blocks[0]) as { blobId: string };
      expect(stored.get(blobId)).toBe('application/octet-stream');
    } finally {
      files.delete('/proj/fake.png');
    }
  });
});
