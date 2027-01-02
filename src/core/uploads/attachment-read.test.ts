import { join } from 'node:path';
import { readFile, writeFile, truncate } from 'node:fs/promises';
import { writeZip } from '../storage';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { testUpload, desktop, hashOf } from './test-upload';
import { accessible, addMessage, fakeVoice } from './test-message';
import { officeMime } from './office';
import { officeType } from './sniff';
import { createBlobAccess } from './blobs';
import { createAttachments } from './attachments';
import { pdf, pcm } from './media-fixtures';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let att: ReturnType<typeof createAttachments>;
let m: ReturnType<typeof seedSession>;
let messageId: string;
let f: ReturnType<typeof fakeVoice>;
beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  m = seedSession(t.db, t.ids);
  messageId = addMessage(u, m);
  f = fakeVoice(u, t.logger);
  const access = createBlobAccess(u.deps, accessible);
  att = createAttachments(u.deps, u.api.claims, access, {
    visibility: accessible,
    provider: f.provider,
    appendTranscript() {},
    truncate: (text, max) => ({ text: text.slice(0, max), truncated: text.length > max }),
  });
});
afterEach(async () => {
  f.close();
  await u.close();
  t.close();
});

it('sends a supported short PDF natively, caps text and keeps binary data out of the prompt', async () => {
  const files = [
    await u.put(pdf(3), 'report.pdf'),
    await u.put(Buffer.from('a'.repeat(100001)), 'question.txt'),
    await u.put(Buffer.from([0, 0, 1, 2]), 'bytes.bin'),
  ];
  t.db.write((tx) => att.attach(tx, desktop.principal, messageId, files));
  const [first, next, last] = await att.parts(messageId, { input: ['pdf'] });
  expect(first).toMatchObject({ type: 'file', mediaType: 'application/pdf' });
  expect(next).toMatchObject({ type: 'text', text: expect.stringContaining('read_attachment') });
  expect(last).toMatchObject({ type: 'text', text: expect.stringContaining('bytes.bin') });
  expect(await att.read({ conversationId: m.conversationId, messageId, ord: 1 })).toHaveLength(
    100001,
  );
});
it('retains waveform metadata privately, adapts native audio, and carries references into a fork', async () => {
  const bytes = pcm(2);
  const waveform = Array<number>(64).fill(0.5);
  const {
    value: { uploadId },
  } = await u.api.uploads.begin(
    { name: 'memo.wav', size: bytes.length, meta: { waveform } },
    desktop,
  );
  await u.api.uploads.append({ uploadId, offset: 0, bytes: bytes.toString('base64') }, desktop);
  const { value } = await u.api.uploads.commit({ uploadId, sha256: hashOf(bytes) }, desktop);
  expect(value.flags).toEqual({});
  const fork = addMessage(u, m);
  t.db.write((tx) => {
    att.attach(tx, desktop.principal, messageId, [value]);
    att.copy(tx, messageId, fork);
  });
  expect(u.deps.blobs.info(value.blobId)?.refs).toBe(2);
  expect(att.audio(fork)).toMatchObject([{ type: 'audio', waveform, durationSeconds: 2 }]);
  expect((await att.parts(fork, { input: ['audio'] }))[0]).toMatchObject({
    type: 'file',
    mediaType: 'audio/wav',
  });
  t.db.write((tx) => att.release(tx, messageId));
  expect(u.deps.blobs.info(value.blobId)?.refs).toBe(1);
});
it('uses a raster display URL even for an SVG attachment', async () => {
  const bytes = Buffer.from(
    '<svg width="10" height="20" xmlns="http://www.w3.org/2000/svg"><rect width="10" height="20" fill="blue"/></svg>',
  );
  const svg = await u.put(bytes, 'art.svg');
  t.db.write((tx) => att.attach(tx, desktop.principal, messageId, [svg]));
  expect(att.list(messageId)[0]!.url).toBe(
    'koda-blob://' + svg.blobId + '?derivative=display-image',
  );
});

it('converts verified Office documents to Markdown and refuses mislabeled Office packages', async () => {
  const path = join(t.dir, 'docx.zip');
  const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  await writeZip(path, [
    {
      name: '[Content_Types].xml',
      bytes: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${mime}.main+xml"/></Types>`,
      ),
    },
    {
      name: '_rels/.rels',
      bytes: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    },
    {
      name: 'word/document.xml',
      bytes: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Imported title</w:t></w:r></w:p></w:body></w:document>`,
      ),
    },
  ]);
  const file = await u.put(await readFile(path), 'report.zip');
  expect(file).toMatchObject({ mime, flags: { extension_mismatch: true } });
  t.db.write((tx) => att.attach(tx, desktop.principal, messageId, [file]));
  expect(await att.parts(messageId, { input: ['text'] })).toMatchObject([
    { type: 'text', text: expect.stringContaining('Imported title') },
  ]);
  const untrusted = addMessage(u, m);
  const plain = await u.put(Buffer.from('<h2>Not a document</h2>'), 'page.html');
  t.db.write((tx) => att.attach(tx, desktop.principal, untrusted, [plain]));
  t.db.conn
    .prepare('UPDATE message_attachments SET mime=? WHERE message_id=?')
    .run(mime, untrusted);
  const before = vi.spyOn(u.deps.media, 'markdown');
  await expect(att.parts(untrusted, { input: ['text'] })).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  expect(before).not.toHaveBeenCalled();
});

it('L14 AC 4 enforces 200 MB before claiming any of ten distinct receipts for the same bytes', async () => {
  const path = join(t.dir, 'large.bin');
  await writeFile(path, '');
  await truncate(path, 20_000_001);
  const grants = Array.from({ length: 10 }, (_, i) => String(i).repeat(22));
  for (const token of grants) u.selections.set(token, path);
  const { value } = await u.api.uploads.fromPaths({ grants }, desktop);
  const send = () => t.db.write((tx) => att.attach(tx, desktop.principal, messageId, value));
  expect(send).toThrowError(expect.objectContaining({ code: 'upload.too_large' }));
  expect(t.db.conn.prepare('SELECT count(*) FROM uploads_pending').pluck().get()).toBe(10);
  expect(u.deps.blobs.info(value[0]!.blobId)?.refs).toBe(10);
}, 60_000);

it('checks the declared workbook part before offering an external spreadsheet action', () => {
  const mime = 'application/vnd.ms-excel.sheet.macroEnabled.12';
  const plain = officeType('xlsx');
  const macro = 'application/vnd.ms-excel.sheet.macroEnabled.main+xml';
  const book = { name: 'xl/workbook.xml', bytes: Buffer.from('<workbook/>') };
  const header = (s: string) => ({
    name: '[Content_Types].xml',
    bytes: Buffer.from('<Types>' + s + '</Types>'),
  });
  const override = (type: string) =>
    '<Override PartName="/xl/workbook.xml" ContentType="' + type + '"/>';
  const valid = header(override(macro));
  expect(officeType('xlsm')).toBe(mime);
  expect(officeMime([valid, book])).toBe(mime);
  expect(officeMime([valid])).toBeUndefined();
  expect(officeMime([header('<!--' + override(macro) + '-->'), book])).toBeUndefined();
  const ordinary = header(override(plain + '.main+xml'));
  expect(officeMime([ordinary, book])).toBe(plain);
  const vba = { name: 'xl/vbaProject.bin', bytes: Buffer.from('placeholder') };
  expect(officeMime([ordinary, book, vba])).toBeUndefined();
  expect(officeMime([ordinary, valid, book])).toBeUndefined();
  expect(
    officeMime([header(override(plain + '.main+xml') + override(macro)), book]),
  ).toBeUndefined();
});
