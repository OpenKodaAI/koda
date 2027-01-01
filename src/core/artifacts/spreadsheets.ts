import type { Worksheet } from 'exceljs';
import type { ContentOf, PreviewTask } from './preview-task.ts';

type Sheet = ContentOf<'sheet'>['sheets'][number];
type Format = NonNullable<Sheet['formats']>[string];

function cellFormat(code: string | undefined): Format | undefined {
  if (!code) return undefined;
  if (code.includes('%')) return 'percent';
  if (/[\p{Sc}]|\[\$/u.test(code)) return 'currency';
  return /^(?:0|#,##0)(?:;|$)/.test(code) ? 'integer' : undefined;
}

function workbookSheet(sheet: Worksheet, rows: number, columns: number): Sheet {
  const count = Math.min(rows, sheet.rowCount);
  const width = Math.min(columns, sheet.columnCount);
  const formats: Record<string, Format> = {};
  const data = Array.from({ length: count }, (_, i) =>
    Array.from({ length: width }, (_, j) => {
      const cell = sheet.getRow(i + 1).getCell(j + 1);
      const found = cellFormat(cell.numFmt);
      if (found) formats[j] ??= found;
      const value = cell.value;
      if (value === null || value === undefined) return null;
      if (typeof value === 'number') return value;
      if (typeof value === 'object' && 'result' in value && typeof value.result === 'number')
        return value.result;
      // Formulae are never evaluated. Their cached results are data like any other cell.
      return cell.text;
    }),
  );
  return { name: sheet.name, rows: data, ...(Object.keys(formats).length ? { formats } : {}) };
}

export async function sheet(input: PreviewTask, ext: string): Promise<ContentOf<'sheet'> | null> {
  const thumb = input.purpose === 'thumbnail';
  const rows = thumb ? 30 : 1000;
  const columns = thumb ? 12 : 50;
  if (ext === 'csv' || ext === 'tsv') {
    const { default: papa } = await import('papaparse');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
    const parsed = papa.parse<string[]>(text, {
      delimiter: ext === 'tsv' ? '\t' : ',',
      preview: rows,
      skipEmptyLines: true,
    });
    if (parsed.errors.length) return null;
    return {
      type: 'sheet',
      sheets: [
        { name: input.title, rows: parsed.data.slice(0, rows).map((row) => row.slice(0, columns)) },
      ],
    };
  }
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(input.bytes).buffer, {
    ignoreNodes: ['drawing', 'legacyDrawing', 'hyperlinks', 'dataValidations', 'extLst'],
  });
  const sheets = book.worksheets
    .slice(0, thumb ? 1 : 10)
    .map((entry) => workbookSheet(entry, rows, columns));
  return sheets.length ? { type: 'sheet', sheets } : null;
}

function children(node: unknown, key: string): unknown[] {
  if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) return [];
  const child: unknown = (node as Record<string, unknown>)[key];
  return Array.isArray(child) ? child : [child];
}

function nested(node: unknown, ...keys: string[]) {
  return keys.reduce<unknown[]>((all, key) => all.flatMap((value) => children(value, key)), [node]);
}

function slideText(root: unknown) {
  const shapes = nested(root, 'sld', 'cSld', 'spTree', 'sp');
  const bullets: string[] = [];
  let title = '';
  for (const shape of shapes) {
    const place = nested(shape, 'nvSpPr', 'nvPr', 'ph', '@_type')[0];
    const lines = nested(shape, 'txBody', 'p')
      .map((p) =>
        nested(p, 'r', 't')
          .filter((t) => typeof t === 'string')
          .join('')
          .trim(),
      )
      .filter(Boolean);
    if (place === 'title' || place === 'ctrTitle') title = lines.join(' ');
    else bullets.push(...lines);
  }
  return { title, bullets };
}

export async function slides(input: PreviewTask): Promise<ContentOf<'slides'> | null> {
  const { XMLParser, XMLValidator } = await import('fast-xml-parser');
  const parser = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
    processEntities: false,
  });
  const entries = input.slides
    ?.filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .slice(0, input.purpose === 'thumbnail' ? 1 : 200);
  if (!entries?.length) return null;
  return {
    type: 'slides',
    slides: entries.map((entry) => {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes);
      if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true)
        throw new Error();
      const root: unknown = parser.parse(text);
      if (!nested(root, 'sld', 'cSld').length) throw new Error();
      return slideText(root);
    }),
  };
}
