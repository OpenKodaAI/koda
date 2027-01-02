import * as z from 'zod';
import { LISTS, WRAPS } from './names';
import { fields, valuesAt, web } from './values';

/**
 * The items in an answer. A connector of Koda gives plain data. A tool of an MCP server gives
 * structured content, or text that is JSON, or prose with links.
 */

const Texts = z.array(z.looseObject({ type: z.string(), text: z.string().optional() }));
const MAX_PARSED = 2_000_000;

export interface Answer {
  data: unknown;
  /** The words of an answer that is no data. */
  prose: string;
}

function json(text: string): unknown {
  const start = text.trimStart();
  if (text.length > MAX_PARSED || !/^[[{]/.test(start)) return undefined;
  try {
    return JSON.parse(start) as unknown;
  } catch {
    return undefined;
  }
}

/** Some database servers put what they read between marks, with a warning around them. */
const MARKED = /<(untrusted[\w-]*)>\s*([\s\S]*?)\s*<\/\1>/;

export function readAnswer(value: unknown): Answer {
  const parts = Array.isArray(value) && value.length > 0 ? Texts.safeParse(value).data : undefined;
  // A list of records can have a `type` too. Only the content of an MCP tool has text.
  const texts = parts?.flatMap((part) => (part.type === 'text' ? [part.text ?? ''] : []));
  if (!texts?.length) {
    const isContent = parts?.every((part) =>
      ['image', 'audio', 'resource', 'resource_link'].includes(part.type),
    );
    return { data: isContent ? undefined : value, prose: '' };
  }
  for (const text of texts) {
    const data = json(text) ?? json(MARKED.exec(text)?.[2] ?? '');
    if (data !== undefined) return { data, prose: '' };
  }
  return { data: undefined, prose: texts.join('\n') };
}

function listAt(data: unknown, path: string): unknown[] | null {
  const found = valuesAt(data, path)[0];
  return Array.isArray(found) ? (found as unknown[]) : null;
}

/** The records of the items: a list that the answer is or holds, or the one item that it is. */
export function records(data: unknown, list: readonly string[] = []): unknown[] {
  if (Array.isArray(data)) return data;
  const top = fields(data);
  if (!top) return [];
  for (const path of [...list, ...LISTS]) {
    const found = listAt(top, path);
    if (found) return found;
  }
  for (const wrap of WRAPS) {
    const inner = fields(top[wrap]);
    if (!inner) continue;
    for (const path of [...list, ...LISTS]) {
      const found = listAt(inner, path);
      if (found) return found;
    }
    return [inner];
  }
  return [top];
}

const LINK = /\[([^\][\n]{1,300})\]\((https:\/\/[^\s()]{1,2000})\)/g;

/** Links of an answer in prose that go to a page of the service. */
export function linkRecords(text: string, pages: readonly string[]): unknown[] {
  const seen = new Set<string>();
  return [...text.slice(0, MAX_PARSED).matchAll(LINK)].flatMap(([, title, href]) => {
    const url = web(href);
    if (!url || seen.has(url) || !under(new URL(url).hostname, pages)) return [];
    seen.add(url);
    return [{ id: url, title, url }];
  });
}

/** `.example.com` stands for every host under it and for the host itself. */
export function under(host: string, hosts: readonly string[]): boolean {
  return hosts.some((one) =>
    one.startsWith('.') ? host === one.slice(1) || host.endsWith(one) : host === one,
  );
}
