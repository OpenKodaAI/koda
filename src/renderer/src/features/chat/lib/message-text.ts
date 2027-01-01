import type { Message } from '@/domain';

/** Plain text of a message: its text blocks joined, for copy, search and reply previews. */
export function messageText(message: Message): string {
  return message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.markdown] : []))
    .join('\n\n')
    .trim();
}

/** One-line preview with markdown markers stripped. */
export function messagePreview(message: Message, max = 120): string {
  const text = messageText(message)
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
