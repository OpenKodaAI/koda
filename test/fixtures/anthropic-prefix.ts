import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { FakeRoute } from '../fake-provider-http';
import { searchFrames } from './anthropic-search';

const block = z.looseObject({
  cache_control: z.object({ type: z.literal('ephemeral') }).optional(),
});
const body = z.object({
  stream: z.literal(true),
  tools: z.array(block).default([]),
  system: z.array(block),
  messages: z.array(z.object({ role: z.string(), content: z.union([z.string(), z.array(block)]) })),
});

export function prefixCache(tokens: (text: string) => number) {
  const saved = new Set<string>();
  const calls: { read: number; total: number }[] = [];
  const route: FakeRoute = (request) => {
    if (request.method !== 'POST' || request.path !== '/v1/messages') return;
    const parsed = body.safeParse(JSON.parse(request.body));
    if (!parsed.success || !parsed.data.tools.length) return;
    const digest = createHash('sha256');
    const next: string[] = [];
    let total = 0,
      read = 0,
      through = 0;
    function count(role: string, { cache_control, ...item }: z.infer<typeof block>) {
      const encoded = JSON.stringify([role, item]);
      digest.update(encoded);
      total += tokens(encoded);
      const key = digest.copy().digest('hex');
      if (saved.has(key)) read = total;
      if (cache_control) {
        next.push(key);
        through = total;
      }
    }
    for (const t of parsed.data.tools) count('tool', t);
    for (const s of parsed.data.system) count('system', s);
    for (const m of parsed.data.messages) {
      if (typeof m.content === 'string') count(m.role, { type: 'text', text: m.content });
      else for (const part of m.content) count(m.role, part);
    }
    for (const entry of next) saved.add(entry);
    calls.push({ read, total });
    const usage = {
      input_tokens: total - Math.max(read, through),
      cache_read_input_tokens: read,
      cache_creation_input_tokens: Math.max(0, through - read),
    };
    const { start, end, delta, reply } = searchFrames;
    if (calls.length > 2) return reply([], null, false, usage);
    const parts = [
      start(0, { type: 'tool_use', id: 'toolu_dir' + calls.length, name: 'list_dir', input: {} }),
      delta(0, {
        type: 'input_json_delta',
        partial_json: JSON.stringify({ path: '.', depth: calls.length }),
      }),
      end(0),
    ];
    return reply(parts, null, false, usage, 'tool_use');
  };
  return { calls, route };
}
