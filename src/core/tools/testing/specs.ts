import * as z from 'zod';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import { defineTool, type ToolCtx, type ToolResult } from '../registry/spec';

/**
 * Test-only tool specs (imported by `*.test.ts` alone): an echo, a sleeper that waits for its
 * signal, a failing tool, and fakes of a `send` tool and of a process-set tool.
 */

export interface Spy {
  calls: unknown[];
  release: (() => void)[];
}

const base = {
  origin: 'native' as const,
  description: 'test tool',
  taints: false,
  timeout: { defaultMs: 30_000, maxMs: 120_000 },
  maxResultTokens: 1_000,
  deferred: false,
  available: () => true,
};

function waitForAbort(ctx: ToolCtx, spy: Spy): Promise<never> {
  return new Promise((_resolve, reject) => {
    spy.release.push(() => reject(new KodaError('core.internal')));
    ctx.signal.addEventListener('abort', () => reject(new KodaError('run.user_stopped')), {
      once: true,
    });
  });
}

export function testSpecs(spy: Spy = { calls: [], release: [] }) {
  const echo = defineTool({
    ...base,
    name: 'echo',
    group: 'meta',
    classes: ['read'] as readonly ToolClass[],
    input: z.object({ text: z.string(), repeat: z.number().int().min(1).optional() }).strict(),
    concurrency: 'parallel',
    view: { kind: 'read', labelKey: 'tool.label.read', activityKey: 'tool.activity.reading' },
    execute: (input, ctx): Promise<ToolResult> => {
      spy.calls.push(input);
      ctx.emitOutput(input.text);
      return Promise.resolve({ output: input.text.repeat(input.repeat ?? 1) });
    },
  });
  const hold = (
    name: string,
    classes: readonly ToolClass[],
    extra: { processSet?: boolean } = {},
  ) =>
    defineTool<{ id: string }, never>({
      ...base,
      name,
      group: 'meta',
      classes,
      input: z.object({ id: z.string() }).strict(),
      concurrency: classes.every((c) => c === 'read') ? 'parallel' : 'serial',
      view: { kind: 'tool', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
      ...extra,
      execute: (input, ctx) => {
        spy.calls.push({ name, ...input });
        ctx.emitOutput(`partial ${input.id}`);
        return waitForAbort(ctx, spy);
      },
    });
  const write = defineTool({
    ...base,
    name: 'note',
    group: 'meta',
    classes: ['write'] as readonly ToolClass[],
    input: z.object({ id: z.string() }).strict(),
    concurrency: 'serial',
    view: { kind: 'edit', labelKey: 'tool.label.edited', activityKey: 'tool.activity.editing' },
    execute: (input) => {
      spy.calls.push({ name: 'note', ...input });
      return Promise.resolve({ output: `noted ${input.id}` });
    },
  });
  const fail = defineTool({
    ...base,
    name: 'boom',
    group: 'meta',
    classes: ['read'] as readonly ToolClass[],
    input: z.object({}).strict(),
    concurrency: 'serial',
    view: { kind: 'tool', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    execute: () => Promise.reject(new KodaError('fs.not_found', { detail: 'gone' })),
  });
  const fetchLike = defineTool({
    ...base,
    name: 'fetch_page',
    group: 'meta',
    classes: ['read', 'network'] as readonly ToolClass[],
    input: z.object({ body: z.string() }).strict(),
    taints: true,
    concurrency: 'parallel',
    view: {
      kind: 'web',
      labelKey: 'tool.label.fetched',
      activityKey: 'tool.activity.fetching',
      target: () => 'https://example.test/page',
    },
    execute: (input) => Promise.resolve({ output: input.body }),
  });
  return {
    spy,
    echo,
    write,
    fail,
    fetchLike,
    sleeper: hold('sleeper', ['read']),
    send: hold('fake_send', ['network', 'send']),
    proc: hold('fake_proc', ['execute'], { processSet: true }),
    slowFetch: hold('slow_fetch', ['read', 'network']),
  };
}
