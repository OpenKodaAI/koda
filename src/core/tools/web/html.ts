import { runInContext, createContext } from 'node:vm';
import type TurndownService from 'turndown';
import { onDemand } from '../../kernel';

const turndown = onDemand<typeof TurndownService>('turndown');

/**
 * HTML of a fetched page as Markdown or plain text for `web_fetch` (L08 §5.10). Page text is
 * untrusted data: the envelope (L08 §5.5) wraps it afterwards.
 *
 * Bounded work (adv-m3 tools #7): a hostile page must not freeze the Core's event loop. So the
 * converters see at most `MAX_CONVERT_CHARS`; comments and script, style and embedded content are
 * removed by a linear scanner (no regex that rescans to the end of the input per occurrence; an
 * unclosed `<script` drops the rest, as a browser would); text and title extraction are linear
 * scanners; and Turndown (quadratic on deeply nested markup: 256 KiB of nested `<div>` takes over
 * 20 s) runs under a hard `CONVERT_MS` limit (`node:vm` timeout), falling back to the linear text
 * conversion when it is exceeded.
 */

/** The most characters of a page handed to a converter (the model sees ≤ 8,000 tokens anyway). */
export const MAX_CONVERT_CHARS = 2 * 1024 * 1024;
/** Hard limit of one Turndown conversion; past it the page is converted as plain text. */
export const CONVERT_MS = 1_000;

const DROPPED = [
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'canvas',
  'form',
  'head',
  'title',
] as const;
const DROP: ReadonlySet<string> = new Set(DROPPED);

const BLOCK: ReadonlySet<string> = new Set([
  'p',
  'div',
  'br',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'header',
  'footer',
  'pre',
  'blockquote',
  'table',
  'ul',
  'ol',
]);

/** ASCII lower case, same length as the input (indexes stay valid), linear. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

const NAME_MAX = 32;

function isNameChar(code: number, first: boolean): boolean {
  const alpha = code >= 97 && code <= 122;
  return first ? alpha : alpha || (code >= 48 && code <= 57) || code === 45;
}

/** The tag name starting at `at` in `lower` (`[a-z][a-z0-9-]*`, ≤ 32 chars), or ''. */
function nameAt(lower: string, at: number): string {
  let end = at;
  while (end < lower.length && end - at < NAME_MAX && isNameChar(lower.charCodeAt(end), end === at))
    end += 1;
  return lower.slice(at, end);
}

/** True when the character after a tag name ends the name (`>`, `/`, whitespace, end). */
function endsName(lower: string, at: number): boolean {
  if (at >= lower.length) return true;
  const c = lower[at];
  return (
    c === '>' || c === '/' || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'
  );
}

/** The index just past the `</name …>` that closes an element opened before `from`, or -1. */
function closeOf(lower: string, name: string, from: number): number {
  let at = from;
  for (;;) {
    const close = lower.indexOf(`</${name}`, at);
    if (close < 0) return -1;
    if (endsName(lower, close + 2 + name.length)) {
      const gt = lower.indexOf('>', close);
      return gt < 0 ? -1 : gt + 1;
    }
    at = close + 2;
  }
}

/**
 * Removes comments and the dropped elements with their content, in one forward pass. Each search
 * starts where the previous one ended, and an element or comment that is never closed ends the
 * scan, so the work is linear in the input.
 */
export function stripDropped(html: string): string {
  const lower = asciiLower(html);
  const parts: string[] = [];
  let kept = 0; // start of the text not yet copied
  let i = 0;
  const drop = (from: number, to: number) => {
    parts.push(html.slice(kept, from), ' ');
    kept = to;
    i = to;
  };
  while (i < html.length) {
    const lt = lower.indexOf('<', i);
    if (lt < 0) break;
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      // An unclosed comment hides the rest.
      if (end < 0) return parts.join('') + html.slice(kept, lt);
      drop(lt, end + 3);
      continue;
    }
    const name = nameAt(lower, lt + 1);
    if (name !== '' && DROP.has(name) && endsName(lower, lt + 1 + name.length)) {
      const after = closeOf(lower, name, lt + 1 + name.length);
      // Never closed: the rest of the page is inside it.
      if (after < 0) return parts.join('') + html.slice(kept, lt);
      drop(lt, after);
      continue;
    }
    i = lt + 1;
  }
  return parts.join('') + html.slice(kept);
}

const capped = (html: string) =>
  html.length > MAX_CONVERT_CHARS ? html.slice(0, MAX_CONVERT_CHARS) : html;

function converter(): TurndownService {
  const service = new (turndown())({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  service.remove([...DROPPED]);
  return service;
}

let shared: TurndownService | undefined;

/**
 * Markdown of a page. Turndown runs inside a `node:vm` call whose timeout terminates it (the
 * watchdog stops any JavaScript running on the thread); its instance is then discarded and the
 * page is returned as plain text instead.
 */
export function htmlToMarkdown(html: string, limitMs = CONVERT_MS): string {
  const clean = stripDropped(capped(html));
  shared ??= converter();
  const context = createContext({ service: shared, html: clean });
  try {
    const markdown: unknown = runInContext('service.turndown(html)', context, {
      timeout: limitMs,
    });
    return typeof markdown === 'string' ? markdown.trim() : htmlToText(clean);
  } catch {
    shared = undefined;
    return htmlToText(clean);
  }
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,32});/gi, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** Tags removed in one forward pass: a block tag becomes a line break, any other nothing. */
function stripTags(html: string): string {
  const lower = asciiLower(html);
  const parts: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      parts.push(html.slice(i));
      break;
    }
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) {
      // No tag ends after this point: the rest is text.
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, lt));
    const name = nameAt(lower, lower[lt + 1] === '/' ? lt + 2 : lt + 1);
    if (BLOCK.has(name)) parts.push('\n');
    i = gt + 1;
  }
  return parts.join('');
}

export function htmlToText(html: string): string {
  const text = decodeEntities(stripTags(stripDropped(capped(html))));
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter((line, i, lines) => line !== '' || (i > 0 && lines[i - 1] !== ''))
    .join('\n')
    .trim();
}

const TITLE_MAX_SCAN = 64 * 1024;

/** The first `<title>` of the page's head, found with forward searches only. */
export function titleOf(html: string): string | undefined {
  const head = html.slice(0, TITLE_MAX_SCAN);
  const lower = asciiLower(head);
  let open = lower.indexOf('<title');
  while (open >= 0 && !endsName(lower, open + 6)) open = lower.indexOf('<title', open + 6);
  if (open < 0) return undefined;
  const gt = lower.indexOf('>', open);
  if (gt < 0) return undefined;
  const end = lower.indexOf('</title', gt);
  if (end < 0) return undefined;
  const title = decodeEntities(head.slice(gt + 1, end))
    .replace(/\s+/g, ' ')
    .trim();
  return title === '' ? undefined : title.slice(0, 500);
}
