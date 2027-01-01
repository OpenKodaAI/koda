import type { Page } from 'playwright-core';
import * as z from 'zod';
import { hideWhole, shapeSnapshot, valueRefs } from './snapshot-text';
import { askElement, askFrame, askRef } from './isolated';
import { SNAPSHOT_MS } from './limits';
import { documentOf, type PageMemories, type PageMemory } from './page-memory';
import { estimateTokens } from '../../tools';
import type { Target } from './target';

/** Below the limit of the tool, so that the pipeline does not cut inside a node (R4451). */
export const OBSERVE_TOKENS = 8_000;
/** Each field is a question to the page. The value of a field after this many is hidden. */
const MAX_FIELDS = 200;
const MAX_HTML = 1_000_000;
const TITLE_CHARS = 300;
const ADDRESS_CHARS = 2_000;
const FIELD_MS = 1_000;

const Field = z.object({ hide: z.string().nullable() });
const Html = z.object({ html: z.string(), cut: z.boolean() });

export interface Reader {
  memories: PageMemories;
  /** The redactor of L03 over what a page shows. */
  redact(text: string): string;
  markdown(html: string): string;
}

/** Title and address, which can hold a value of the vault too. */
export async function whereabouts(page: Page, memory: PageMemory): Promise<string> {
  if (memory.knows()) await memory.refresh();
  const title = await page.title().catch(() => '');
  // First the value goes and then comes the cut, because a cut value is in no list.
  const shown = memory.clip(title.replace(/\s+/g, ' '), TITLE_CHARS);
  return `Title: ${shown}\nAddress: ${memory.clip(page.url(), ADDRESS_CHARS)}`;
}

/** What the page asked in a window of the browser since the last look. */
export function dialogNotes(memory: PageMemory): string {
  const asked = memory.dialogs.splice(0);
  return asked
    .map(({ type, message }) => {
      const shown = JSON.stringify(memory.scrub(message));
      return `The page opened a dialog (${type}) with the text ${shown}. Koda closed it without a yes.\n`;
    })
    .join('');
}

export async function takeSnapshot({ memories, redact }: Reader, page: Page): Promise<string> {
  const memory = memories.of(page);
  // The references of the one before are void as soon as the browser counts again.
  memory.snapshot = 0;
  // Before the look, so a document that comes in between has another one.
  memory.document = await documentOf(page).catch(() => '');
  const raw = await page.ariaSnapshot({ mode: 'ai', timeout: SNAPSHOT_MS });
  const fields = valueRefs(raw);
  const hide = new Map(fields.slice(MAX_FIELDS).map((ref) => [ref, 'hidden']));
  await memory.refresh();
  await Promise.all(
    fields.slice(0, MAX_FIELDS).map(async (ref) => {
      const field = await askRef(page, ref, 'field', Field, FIELD_MS).catch(() => null);
      const text = field ? field.hide : 'hidden';
      if (text !== null) hide.set(ref, text);
    }),
  );
  const snapshot = memories.next();
  const shaped = shapeSnapshot(redact(memory.scrub(hideWhole(raw, memory.shown()))), {
    prefix: `s${String(snapshot)}`,
    hide,
    maxTokens: OBSERVE_TOKENS,
  });
  memory.refs = shaped.refs;
  memory.snapshot = snapshot;
  return shaped.text === '' ? '(The page is empty.)' : shaped.text;
}

/** A part of the page as Markdown. */
export async function extract(
  { memories, redact, markdown }: Reader,
  page: Page,
  target: Target | null,
): Promise<string> {
  const memory = memories.of(page);
  const input = { max: MAX_HTML };
  const { html, cut } = target
    ? await askElement(target.handle, 'html', Html, input)
    : await askFrame(page.mainFrame(), 'html', Html, { input, timeout: SNAPSHOT_MS });
  if (memory.knows()) await memory.refresh();
  // Before the conversion too, because Markdown puts a backslash into a value.
  const known = memory.clip(html, MAX_HTML, !cut);
  const text = redact(memory.scrub(markdown(known))).trim();
  const paragraphs = text.split(/\n{2,}/);
  const kept: string[] = [];
  let tokens = 0;
  for (const paragraph of paragraphs) {
    tokens += estimateTokens(`${paragraph}\n\n`);
    if (tokens > OBSERVE_TOKENS) break;
    kept.push(paragraph);
  }
  // One paragraph longer than the whole limit.
  if (kept.length === 0 && text !== '') kept.push(text.slice(0, OBSERVE_TOKENS * 3));
  const shown = kept.join('\n\n');
  const more = cut || shown.length < text.length;
  if (more) kept.push('[The rest is left out. Give the ref of a smaller part to read it.]');
  return kept.join('\n\n') || '(No text here.)';
}
