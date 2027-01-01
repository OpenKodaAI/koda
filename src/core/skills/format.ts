import { isAlias, isMap, isNode, parseDocument, visit } from 'yaml';
import * as z from 'zod';
import { SkillFormSchema, SkillSlugSchema } from '@koda/contracts/entities/skills';
import { KodaError } from '../kernel';

export const MAX_SOURCE = 256 * 1024;
const fields = SkillFormSchema.pick({
  name: true,
  title: true,
  description: true,
  instructions: true,
  tools: true,
});
export const extraSchema = z.strictObject({
  header: z.string().max(MAX_SOURCE).optional(),
  eol: z.enum(['\r\n', '\n']).optional(),
  trailing: z.boolean().optional(),
});
export type SkillContent = z.infer<typeof fields> & { extra: z.infer<typeof extraSchema> };

function invalid(): never {
  throw new KodaError('import.invalid');
}

function parseHeader(header: string) {
  const document = parseDocument(header, { strict: true, uniqueKeys: true, prettyErrors: false });
  if (document.errors.length || document.warnings.length || !isMap(document.contents)) invalid();
  let nodes = 0;
  visit(document, (_, node, path) => {
    if (path.length > 20 || ++nodes > 4096 || isAlias(node)) invalid();
    if (isNode(node) && (node.anchor || node.tag)) invalid();
  });
  return document;
}

const data = z.object({
  name: z.string(),
  description: z.string(),
  license: z.string().optional(),
  compatibility: z.string().max(500).optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});

function titleFromName(name: string) {
  return name.charAt(0).toUpperCase() + name.slice(1).replaceAll('-', ' ');
}

/** Koda-authored skills default to user-invocable. Preserve an import's opt-out. */
export function userInvocable(extra: SkillContent['extra']): boolean {
  if (!extra.header) return true;
  const value = parseHeader(extra.header).get('user-invocable');
  return value === undefined || value === true || value === 'true';
}

function readHeader(header: string) {
  const document = parseHeader(header);
  const value = data.parse(document.toJS({ maxAliasCount: 0 }));
  const name = SkillSlugSchema.parse(value.name.replace(/^koda-/, ''));
  const title = value.metadata?.['koda-title'] ?? titleFromName(name);
  const tools =
    value.metadata?.['koda-tools']
      ?.split(',')
      .map((x) => x.trim())
      .filter(Boolean) ?? [];
  return { document, name, title, tools, rawName: value.name, description: value.description };
}

export function parseSkill(folder: string, bytes: Uint8Array): SkillContent {
  if (bytes.byteLength > MAX_SOURCE) throw new KodaError('import.too_large');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const match = /^---(\r?\n)([\s\S]*?\r?\n)---(\r?\n|$)/.exec(text);
    if (!match?.[2] || text.includes('\0')) invalid();
    const header = match[2];
    const { name, title, tools, description } = readHeader(header);
    if (folder.replace(/^koda-/, '') !== name || !title.trim() || description.trim().length < 12)
      invalid();
    const instructions = text.slice(match[0].length);
    return {
      ...fields.parse({ name, title, tools, description, instructions }),
      extra: extraSchema.parse({ header, eol: match[1], trailing: Boolean(match[3]) }),
    };
  } catch {
    invalid();
  }
}

function headerFor(content: SkillContent, name: string, eol: string) {
  const { title, tools, description, extra } = content;
  if (!extra.header) {
    const yaml = [
      'name: ' + name,
      'description: ' + JSON.stringify(description),
      'metadata:',
      '  koda-title: ' + JSON.stringify(title),
      '  koda-tools: ' + JSON.stringify(tools.join(', ')),
    ];
    return yaml.join(eol) + eol;
  }
  const parsed = readHeader(extra.header);
  const doc = parsed.document;
  // Preserve the original YAML, including comments and unknown fields, on an unedited export.
  if (
    parsed.rawName === name &&
    description === parsed.description &&
    title === parsed.title &&
    tools.join(',') === parsed.tools.join(',')
  )
    return extra.header;
  if (parsed.rawName !== name) doc.set('name', name);
  if (description !== parsed.description) doc.set('description', description);
  if (title !== parsed.title || title !== titleFromName(name))
    doc.setIn(['metadata', 'koda-title'], title);
  if (tools.join(',') !== parsed.tools.join(','))
    doc.setIn(['metadata', 'koda-tools'], tools.join(', '));
  return doc.toString({ lineWidth: 0 }).replaceAll('\n', eol);
}

export function renderSkill(content: SkillContent, cli = false): Buffer {
  const name = cli ? 'koda-' + content.name : content.name;
  const eol = content.extra.eol ?? '\n';
  const last = content.extra.trailing === false && !content.instructions ? '' : eol;
  try {
    const source =
      '---' + eol + headerFor(content, name, eol) + '---' + last + content.instructions;
    const bytes = Buffer.from(source);
    if (bytes.length > MAX_SOURCE) throw new KodaError('import.too_large');
    return bytes;
  } catch (error) {
    if (error instanceof KodaError) throw error;
    invalid();
  }
}
