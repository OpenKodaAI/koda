import type { OutputOf } from '@/services';

type Messages = OutputOf<'mcp.getPrompt'>['value']['messages'];
type Role = Messages[number]['role'];
// SEND_LIMITS lives in the Zod RPC module, outside the renderer bundle.
const textMax = 100_000;

function plainText({ content }: Messages[number]) {
  if (content.type === 'text') return content.text;
  const embedded = content.resource;
  if (content.type === 'resource' && embedded && typeof embedded === 'object' && 'text' in embedded)
    return embedded.text;
  return undefined;
}

export function promptDraft(
  current: string,
  messages: Messages,
  labels: Record<Role, string>,
  plan = false,
) {
  const blocks: string[] = [];
  for (const message of messages) {
    const text = plainText(message);
    if (typeof text !== 'string' || !text.trim()) return { error: 'unsupported' } as const;
    blocks.push(
      messages.length === 1 && message.role === 'user' ? text : labels[message.role] + ': ' + text,
    );
  }
  if (!blocks.length) return { error: 'unsupported' } as const;
  const draft = (current ? current + '\n' : '') + blocks.join('\n\n');
  if (draft.length + (plan ? '/plan '.length : 0) > textMax) return { error: 'tooLong' } as const;
  return { draft };
}
