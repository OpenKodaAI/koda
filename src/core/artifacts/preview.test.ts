import { MessageChannel } from 'node:worker_threads';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { afterAll, expect, it } from 'vitest';
import { ArtifactContentSchema, type ArtifactType } from '@koda/contracts/entities/artifacts';
import { realClock } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';
import { writeZip } from '../storage';
import { createPreviewWorker, previewEntry } from './preview';

it('finds the worker both from a shared main chunk and a standalone entry', () => {
  for (const module of ['file:///out/main/core.js', 'file:///out/main/chunks/core.js']) {
    expect(previewEntry(module).href).toBe('file:///out/main/artifact-preview.js');
  }
  expect(previewEntry('file:///src/core/artifacts/preview.ts').href).toBe(
    'file:///src/core/artifacts/preview-worker.ts',
  );
});

const temp = tempDir();
const worker = createPreviewWorker({ clock: realClock });
afterAll(async () => {
  await worker.close();
  temp.cleanup();
});
const src = 'koda-blob://blb_' + 'a'.repeat(64) + '?derivative=display-image';

it('L14 §5.9 only requests eligible srcset siblings when commas are part of URLs', async () => {
  const { port1, port2 } = new MessageChannel();
  const reads: string[] = [];
  port1.on('message', (path: string) => {
    reads.push(path);
    port1.postMessage(path === 'small,blue.png' ? Uint8Array.of(137, 80, 78, 71) : null);
  });
  const embedded = 'data:image/svg+xml,%3Csvg%20viewBox=%220,0,1,1%22/%3E';
  try {
    const result = await worker.inline({
      type: 'page-inline',
      port: port2,
      limit: 4096,
      bytes: Buffer.from(
        `<img srcset="  ${embedded}, small,blue.png 2x, ../private.png 3x, https://outside.invalid/a.jpg 4x">`,
      ),
    });
    expect(reads).toEqual(['small,blue.png']);
    expect(result?.html).toContain(`srcset="${embedded}, data:image/png;base64,iVBORw== 2x"`);
    expect(result?.omitted).toEqual(['../private.png', '[unavailable]']);
  } finally {
    port1.close();
    port2.close();
  }
});
async function preview(
  type: ArtifactType,
  title: string,
  data: string | Uint8Array,
  purpose: 'viewer' | 'thumbnail' = 'viewer',
  slides?: { name: string; bytes: Uint8Array }[],
) {
  const content = await worker.run({
    type,
    title,
    bytes: Buffer.from(data),
    src,
    purpose,
    ...(slides ? { slides } : {}),
  });
  return content && ArtifactContentSchema.parse(content);
}

it('L14 AC 13: converts markdown, bounded code, charts and inert page fallback text in an isolated worker', async () => {
  expect(await preview('markdown', 'notes.md', '# Outline')).toEqual({
    type: 'markdown',
    markdown: '# Outline',
  });
  const code = await preview('code', 'app.ts', 'let i=0;\n'.repeat(10001));
  expect(code).toMatchObject({ language: 'typescript', truncated: true });
  expect(code?.type === 'code' && code.code.split('\n').length).toBe(10000);
  expect(await preview('code', 'app.py', 'x=1\n'.repeat(45), 'thumbnail')).toMatchObject({
    language: 'python',
    code: Array(40).fill('x=1').join('\n'),
  });
  const chart = { labels: ['June'], series: [{ name: 'Visitors', values: [3] }] };
  expect(await preview('chart', 'visitors.chart.json', JSON.stringify(chart))).toEqual({
    type: 'chart',
    ...chart,
  });
  const page = await preview(
    'page',
    'index.html',
    '<html><head><title>Agenda</title></head><body><p>Tour guide</p><script>ignored()</script></body></html>',
  );
  expect(page).toMatchObject({ type: 'page', title: 'Agenda', url: 'index.html' });
  expect(JSON.stringify(page)).toContain('Tour guide');
  expect(JSON.stringify(page)).not.toContain('ignored');
}, 60_000);

it('L14 AC 13: keeps spreadsheet numbers and formats and limits thumbnails to the first 30 by 12 cells', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Budget');
  sheet.addRow([100, 0.2, 5]);
  sheet.getCell('A1').numFmt = '$0.00';
  sheet.getCell('B1').numFmt = '0%';
  sheet.getCell('C1').numFmt = '#,##0';
  const bytes = await book.xlsx.writeBuffer();
  expect(await preview('sheet', 'Budget.xlsx', Buffer.from(bytes))).toMatchObject({
    type: 'sheet',
    sheets: [
      {
        name: 'Budget',
        rows: [[100, 0.2, 5]],
        formats: { '0': 'currency', '1': 'percent', '2': 'integer' },
      },
    ],
  });
  const table = await preview(
    'sheet',
    'big.csv',
    Array(60).fill(Array(30).fill('hi').join(',')).join('\n'),
    'thumbnail',
  );
  expect(table?.type === 'sheet' && table.sheets[0]?.rows.length).toBe(30);
  expect(table?.type === 'sheet' && table.sheets[0]?.rows[0]?.length).toBe(12);
}, 60_000);

it('L14 AC 13: reads Word heading and explicit page breaks, PowerPoint placeholders and bullet runs', async () => {
  const doc = join(temp.path, 'notes.docx');
  const body =
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Review</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>Part two</w:t></w:r></w:p>';
  await writeZip(doc, [
    {
      name: 'word/document.xml',
      bytes: Buffer.from(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
      ),
    },
  ]);
  expect(await preview('document', 'notes.docx', await readFile(doc))).toMatchObject({
    type: 'document',
    pages: [[{ kind: 'h1', text: 'Review' }], [{ kind: 'p', text: 'Part two' }]],
  });
  const shape = (title: string, text: string) =>
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${title}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const slide = Buffer.from(
    `<p:sld><p:cSld><p:spTree>${shape('title', 'Schedule')}${shape('body', 'Review')}</p:spTree></p:cSld></p:sld>`,
  );
  expect(
    await preview('slides', 'deck.pptx', '', 'viewer', [
      { name: 'ppt/slides/slide1.xml', bytes: slide },
    ]),
  ).toEqual({ type: 'slides', slides: [{ title: 'Schedule', bullets: ['Review'] }] });
}, 60_000);

it('L14 AC 13: generates an image tint and a private URL and rejects external SVG assets', async () => {
  const svg = (image: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"><rect width="45" height="20" fill="red"/>${image}</svg>`;
  expect(await preview('image', 'art.svg', svg(''))).toMatchObject({
    type: 'image',
    src,
    width: 50,
    height: 20,
    transparent: true,
  });
  expect(await preview('image', 'art.svg', svg('<image href="file:///ignored"/>'))).toBeNull();
}, 60_000);

it('L14 AC 13: rejects oversized, corrupt and unsupported previews and terminates a timed-out conversion', async () => {
  expect(await preview('chart', 'x.chart.json', '{"labels":"bad"}')).toBeNull();
  expect(await preview('pdf', 'broken.pdf', '%PDF-1.1')).toBeNull();
  expect(await preview('document', 'x.rtf', 'abc')).toBeNull();
  expect(await preview('code', 'x.js', Buffer.alloc(50_000_001))).toBeNull();
  const { clock } = testKernel();
  const slow = createPreviewWorker({ clock });
  try {
    const task = slow.run({
      type: 'image',
      title: 'a.jpg',
      bytes: Buffer.alloc(2),
      src,
      purpose: 'viewer',
    });
    clock.advance(10000);
    expect(await task).toBeNull();
  } finally {
    await slow.close();
  }
}, 60_000);

it('L14 AC 13: extracts PDF text as paragraph blocks', async () => {
  const stream = 'BT /F1 12 Tf 5 40 Td (Morning) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 120 80] /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let data = '%PDF-1.4\n';
  const offsets = objects.map((value, index) => {
    const line = String(data.length).padStart(10, '0') + ' 00000 n ';
    data += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return line;
  });
  data += `xref\n0 6\n0000000000 65535 f \n${offsets.join('\n')}\ntrailer << /Size 6 /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`;
  expect(await preview('pdf', 'page.pdf', data)).toEqual({
    type: 'pdf',
    pages: [[{ kind: 'p', text: 'Morning' }]],
  });
}, 60_000);
