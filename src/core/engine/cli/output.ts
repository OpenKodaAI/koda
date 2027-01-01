import * as z from 'zod';
import { stripAnsi, UpdatePlanInputSchema } from '../../tools';
import type { Attempt, CliHost } from './host';

const plan = z.array(
  z.object({
    label: z.string().optional(),
    step: z.string().optional(),
    content: z.string().optional(),
    status: z.string(),
  }),
);
function planStatus(status: string) {
  if (status === 'in_progress' || status === 'inProgress') return 'active';
  return status === 'completed' ? 'done' : status;
}
export function output({ host, a }: { host: CliHost; a: Attempt }) {
  const { deps, writer } = host;
  const streams = { text: deps.streamRedactor(), reasoning: deps.streamRedactor() };
  let index: number | null = null;
  const append = (c: keyof typeof streams, text: string) => {
    if (text && !a.stop.signal.aborted)
      writer.delta(a.messageId, c, deps.context.redactor.redact(stripAnsi(text)).text);
  };
  const flush = () => {
    append('reasoning', streams.reasoning.end());
    append('text', streams.text.end());
  };
  a.release = flush;
  a.flush = () => {
    flush();
    index = null;
  };
  return {
    flush,
    delta(c: keyof typeof streams, text: string) {
      // What one stream holds back comes before the first text of the other.
      const other = c === 'text' ? 'reasoning' : 'text';
      append(other, streams[other].end());
      append(c, streams[c].push(stripAnsi(text)));
    },
    plan(items: unknown[]) {
      const parsed = plan.safeParse(items);
      if (!parsed.success) return;
      const value = UpdatePlanInputSchema.safeParse({
        title: 'Plan',
        steps: parsed.data.map((item) => ({
          label: deps.context.redactor
            .redact(stripAnsi(item.label ?? item.step ?? item.content ?? ''))
            .text.slice(0, 500),
          status: planStatus(item.status),
        })),
      });
      if (!value.success) return;
      flush();
      const block = { type: 'plan' as const, ...value.data };
      if (index === null) index = writer.appendBlock(a.messageId, block);
      else writer.updateBlock(a.messageId, index, block, 'runtime');
    },
  };
}
