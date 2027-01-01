import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { enableVectors, probeBundledSandbox } from '../../api/smoke';
import { encode } from '../../kernel';
import { imageSource } from '../../kernel/image-codec';

/**
 * What the packages of a packed app have to do on this computer (L29 §5.7). Each check loads the
 * file that the app loads and uses it once, because a library can load and still be the wrong one.
 */
export interface ModuleCheck {
  name: string;
  /** Resolves with a word about what it saw. */
  run(folder: string): Promise<string> | string;
  /** Systems for which its authors make no build (the limits in L29 §5.1). */
  noBuild?: readonly string[];
}

const load = createRequire(import.meta.url);
/** Of a package that only another one names. */
const through = (owner: string, name: string): unknown => createRequire(load.resolve(owner))(name);
const has = (value: unknown, what: string) => {
  if (value === undefined || value === null) throw new Error(`${what} is missing`);
  return 'loaded';
};
const hello = (text: string) => {
  if (!text.includes('Koda')) throw new Error('read something else');
  return 'read';
};

function nearest(folder: string): string {
  const Database = load('better-sqlite3') as typeof BetterSqlite3;
  const db = new Database(join(folder, 'smoke.db'));
  try {
    if (!enableVectors(db)) throw new Error('the extension did not load');
    db.exec('CREATE VIRTUAL TABLE near USING vec0(embedding float[3])');
    const add = db.prepare('INSERT INTO near(rowid, embedding) VALUES (?, ?)');
    for (const [id, vector] of [
      [1n, [1, 0, 0]],
      [2n, [0, 1, 0]],
      [3n, [0, 0, 1]],
    ] as const)
      add.run(id, Buffer.from(new Float32Array(vector).buffer));
    const query = Buffer.from(new Float32Array([0.1, 0.9, 0]).buffer);
    const found = db
      .prepare('SELECT rowid FROM near WHERE embedding MATCH ? AND k = 1')
      .pluck()
      .get(query);
    if (found !== 2) throw new Error('the nearest row is another one');
    return 'nearest row found';
  } finally {
    db.close();
  }
}

function database(folder: string): string {
  const Database = load('better-sqlite3') as typeof BetterSqlite3;
  const db = new Database(join(folder, 'smoke.db'));
  try {
    db.exec('CREATE VIRTUAL TABLE words USING fts5(word)');
    return `SQLite ${String(db.prepare('SELECT sqlite_version()').pluck().get())}`;
  } finally {
    db.close();
  }
}

/** One red pixel. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

async function picture(): Promise<string> {
  const { meta, raster } = await imageSource(Buffer.from(PIXEL, 'base64'));
  const out = await raster().webp().toBuffer();
  if (meta.width !== 1 || out.toString('latin1', 8, 12) !== 'WEBP') throw new Error('not decoded');
  return 'png to webp';
}

async function drawing(): Promise<string> {
  const { createCanvas } = await import('@napi-rs/canvas');
  return `${createCanvas(8, 8).toBuffer('image/png').length} bytes`;
}

async function sheet(): Promise<string> {
  const { default: excel } = await import('exceljs');
  const book = new excel.Workbook();
  book.addWorksheet('one').getCell('A1').value = 'Koda';
  const again = new excel.Workbook();
  await again.xlsx.load(await book.xlsx.writeBuffer());
  return hello(String(again.getWorksheet('one')?.getCell('A1').value));
}

async function office(folder: string): Promise<string> {
  const { parseOffice } = await import('officeparser');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'smoke.rtf');
  writeFileSync(file, '{\\rtf1\\ansi Koda}');
  return hello(JSON.stringify(await parseOffice(readFileSync(file))));
}

/** The programs in C and Rust, and the packages from which the build leaves files out. */
export const MODULE_CHECKS: readonly ModuleCheck[] = [
  { name: 'better-sqlite3', run: database },
  { name: 'sqlite-vec', run: nearest, noBuild: ['win32-arm64'] },
  { name: 'sharp', run: picture },
  { name: '@napi-rs/canvas', run: drawing },
  {
    name: 'robotjs',
    run: () => has((load('robotjs') as { getMousePos?: unknown }).getMousePos, 'getMousePos'),
  },
  {
    name: 'onnxruntime-node',
    noBuild: ['darwin-x64'],
    run() {
      const { InferenceSession } = through('@huggingface/transformers', 'onnxruntime-node') as {
        InferenceSession?: unknown;
      };
      return has(InferenceSession, 'InferenceSession');
    },
  },
  {
    name: '@huggingface/transformers',
    // It loads `onnxruntime-node`.
    noBuild: ['darwin-x64'],
    run: async () => has((await import('@huggingface/transformers')).pipeline, 'pipeline'),
  },
  {
    name: 'tesseract.js-core',
    run: async () => {
      const start = through('tesseract.js', 'tesseract.js-core/tesseract-core-lstm') as (
        options: object,
      ) => Promise<{ TessBaseAPI?: unknown }>;
      return has((await start({})).TessBaseAPI, 'TessBaseAPI');
    },
  },
  { name: 'sandbox', run: probeBundledSandbox },
  { name: 'exceljs', run: sheet },
  { name: 'officeparser', run: office },
  { name: 'mediabunny', run: async () => has((await import('mediabunny')).Input, 'Input') },
  {
    name: 'gpt-tokenizer',
    run: () => `${encode('Koda').length} tokens`,
  },
  { name: 'turndown', run: () => has(load('turndown'), 'turndown') },
  {
    name: 'fast-xml-parser',
    run: () => has((load('fast-xml-parser') as { XMLParser?: unknown }).XMLParser, 'XMLParser'),
  },
  { name: 'unpdf', run: async () => has((await import('unpdf')).getDocumentProxy, 'a reader') },
  {
    name: 'playwright-core',
    run: () => has((load('playwright-core') as { chromium?: unknown }).chromium, 'chromium'),
  },
];

export type ModuleResult =
  { ok: true; saw: string } | { ok: true; skipped: true } | { ok: false; error: string };

export async function runCheck(
  check: ModuleCheck,
  folder: string,
  system = `${process.platform}-${process.arch}`,
): Promise<ModuleResult> {
  try {
    return { ok: true, saw: await check.run(folder) };
  } catch (error) {
    if (check.noBuild?.includes(system)) return { ok: true, skipped: true };
    return {
      ok: false,
      error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    };
  }
}
