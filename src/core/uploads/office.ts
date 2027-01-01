import type * as xml from 'fast-xml-parser';
import * as z from 'zod';
import { onDemand } from '../kernel';
import { officeType } from './sniff';

const parsers = onDemand<typeof xml>('fast-xml-parser');

const microsoft = ['docx', 'pptx', 'xlsx', 'xlsm'];
const openDocument = ['odt', 'ods', 'odp'];
const all = [...microsoft, ...openDocument];
const macro = 'application/vnd.ms-excel.sheet.macroEnabled.main+xml';
const maxTypes = 512 * 1024;
type Entry = { name: string; bytes: Buffer };
const partSchema = z.object({ PartName: z.string(), ContentType: z.string() });
const parts = z.object({
  Types: z.object({ Override: z.union([z.array(partSchema), partSchema]) }),
});

export function isOffice(mime: string) {
  return all.some((ext) => officeType(ext) === mime);
}

function mainType(contentType: string) {
  return microsoft.find(
    (ext) =>
      (ext === 'xlsm' ? macro : officeType(ext) + '.main+xml').toLowerCase() ===
      contentType.toLowerCase(),
  );
}

function declarations(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  const { XMLParser } = parsers();
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    removeNSPrefix: true,
    processEntities: false,
    maxNestedTags: 8,
  });
  const found = parts.safeParse(parser.parse(xml, true));
  if (!found.success) return [];
  const value = found.data.Types.Override;
  return Array.isArray(value) ? value : [value];
}

function xmlOffice(files: readonly Entry[]) {
  const headers = files.filter((f) => f.name === '[Content_Types].xml');
  const bytes = headers[0]?.bytes;
  if (headers.length !== 1 || !bytes || bytes.length > maxTypes) return;
  const entries = declarations(bytes.toString('utf8')).filter((row) => mainType(row.ContentType));
  const main = entries[0];
  if (!main || entries.length !== 1) return;
  if (!files.some((f) => f.bytes.length > 0 && '/' + f.name === main.PartName)) return;
  const extension = mainType(main.ContentType);
  if (!extension) return;
  // A renamed workbook must not silently bypass the macro confirmation.
  if (extension !== 'xlsm' && files.some((f) => /(^|\/)vbaproject\.bin$/i.test(f.name))) return;
  return officeType(extension);
}

export function officeMime(files: readonly Entry[]): string | undefined {
  const odf = files
    .find((f) => f.name === 'mimetype')
    ?.bytes.subarray(0, 256)
    .toString('utf8')
    .trim();
  if (odf && openDocument.some((ext) => officeType(ext) === odf)) return odf;
  try {
    return xmlOffice(files);
  } catch {
    return undefined;
  }
}
