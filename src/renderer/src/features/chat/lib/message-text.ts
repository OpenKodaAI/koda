import type { Message, ServiceItem } from '@/domain';

/** What the cards of services in a message are about (L08 §9.4). */
function serviceItems(message: Message): ServiceItem[] {
  return message.blocks.flatMap((block) => (block.type === 'service' ? block.items : []));
}

function textBlocks(message: Message): string {
  return message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.markdown] : []))
    .join('\n\n')
    .trim();
}

/**
 * Plain text of a message: its text blocks joined, for copy, search and reply previews. A message
 * that is only the card of a service gives what the card lists.
 */
export function messageText(message: Message): string {
  return (
    textBlocks(message) ||
    serviceItems(message)
      .map(({ title, url }) => (url ? `- [${title}](${url})` : `- ${title}`))
      .join('\n')
  );
}

/** One-line preview with markdown markers stripped. */
export function messagePreview(message: Message, max = 120): string {
  const text = (
    textBlocks(message).replace(/[*_`#>]/g, '') ||
    serviceItems(message)
      .map(({ title }) => title)
      .join(' · ')
  )
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
