import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';

/**
 * Plain text of a message (L06 §2.5 `messages.text`, §5.10 preview, §5.19 search body): the text
 * blocks joined, plus the titles of decision and form blocks; tool output (work rows, code, diffs)
 * is excluded. Pure: the projector and the search source share it.
 */

export const PREVIEW_MAX = 140;

/**
 * The card of an approval carries a message key as its title (L09 §5.8.2), which only the screen
 * turns into words. It says nothing in a preview or in the search index (R5599).
 */
const isKey = (block: MessageBlockEntity) =>
  block.type === 'decision' && block.title.startsWith('pending.approval.');

export function textOf(blocks: readonly MessageBlockEntity[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.markdown);
    else if ((block.type === 'decision' || block.type === 'form') && !isKey(block))
      parts.push(block.title);
  }
  return parts.join('\n');
}

/** The text blocks only (user and agent text), joined as they were written. */
export function plainText(blocks: readonly MessageBlockEntity[]): string {
  return blocks.flatMap((block) => (block.type === 'text' ? [block.markdown] : [])).join('');
}

/** Markdown reduced to readable text: links to their label, markers and fences dropped. */
export function stripMarkdown(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const TITLED = new Set(['decision', 'form', 'plan', 'cards', 'list', 'stats', 'chart']);

/**
 * L06 §5.10 `preview`: the stripped text, first 140 chars; with no text, the first titled block's
 * title. Attachments are L14's (M4), so an attachment-only message has no preview before then.
 */
export function previewOf(blocks: readonly MessageBlockEntity[]): string {
  const text = stripMarkdown(plainText(blocks));
  if (text.length > 0) return Array.from(text).slice(0, PREVIEW_MAX).join('');
  for (const block of blocks) {
    if (
      TITLED.has(block.type) &&
      'title' in block &&
      typeof block.title === 'string' &&
      !isKey(block)
    ) {
      return Array.from(block.title).slice(0, PREVIEW_MAX).join('');
    }
  }
  return '';
}
