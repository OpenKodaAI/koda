import { PassThrough } from 'node:stream';
import type { JSONRPCMessage } from '@modelcontextprotocol/client';
import { it } from 'vitest';
import { supervisedPipe } from '../../src/core/mcp/protocol/stdio';
import { catalogue, definition } from '../../src/core/mcp/tools/definition';
import { collectPages } from '../../src/core/mcp/tools/discovery';
import type { SpawnedProcess } from '../../src/core/processes';
import { answerLater, answerOf, expect, fc, holds, pieces, textWith } from './support';

/** What an MCP server says: its messages, its tools and its pages (L15 §5.1, §5.3). */

/** The pipe of a server that says `chunks` and ends. */
async function heard(chunks: readonly Uint8Array[]) {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const child = { stdin, stdout, exited: new Promise(() => undefined) };
  const pipe = supervisedPipe(child as unknown as SpawnedProcess);
  const messages: JSONRPCMessage[] = [];
  const errors: Error[] = [];
  const closed = new Promise<void>((resolve) => {
    pipe.onclose = resolve;
  });
  pipe.onmessage = (message) => void messages.push(message);
  pipe.onerror = (error) => void errors.push(error);
  await pipe.start();
  for (const chunk of chunks) stdout.write(chunk);
  stdout.end();
  await closed;
  return { messages, errors };
}

const message = fc
  .record({
    id: fc.oneof(fc.nat(), fc.string({ minLength: 1 })),
    method: fc.string({ minLength: 1 }),
    params: fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 2 }), { maxKeys: 3 }),
  })
  .map((one): JSONRPCMessage => JSON.parse(JSON.stringify({ jsonrpc: '2.0', ...one })) as never)
  // The schema of the SDK checks `_meta`, and leaves out a key that would change the object.
  .filter((one) =>
    ['_meta', '__proto__'].every(
      (key) => !('params' in one && Object.hasOwn(one.params ?? {}, key)),
    ),
  );

it('MCP: each message arrives once and in order, wherever the pipe cuts the bytes', async () => {
  const lines = fc
    .array(message, { maxLength: 5 })
    .chain((messages) =>
      fc.tuple(
        fc.constant(messages),
        pieces(Buffer.from(messages.map((one) => `${JSON.stringify(one)}\n`).join(''))),
      ),
    );
  await holds(
    fc.property(lines, async ([messages, chunks]) => {
      expect(await heard(chunks)).toEqual({ messages, errors: [] });
    }),
  );
});

it('MCP: any bytes end the connection at most once, with a code', async () => {
  const signs = ['\n', '{', '}', '"', '{"jsonrpc":"2.0"', '"id":1', ',', ':', '\r\n', '[]', 'null'];
  const bytes = fc.oneof(
    fc.uint8Array({ maxLength: 200 }),
    textWith(signs).map((text) => new TextEncoder().encode(text)),
  );
  await holds(
    fc.property(
      bytes.chain((all) => pieces(all)),
      async (chunks) => {
        const { errors } = await heard(chunks);
        expect(errors.length).toBeLessThanOrEqual(1);
        for (const error of errors) expect(error).toMatchObject({ code: 'mcp.not_running' });
      },
    ),
  );
});

const target = { prefix: 'mcp__server', transport: 'stdio' as const };
const flag = fc.option(fc.boolean(), { nil: undefined });
const tool = fc.record({
  name: fc.string({ unit: 'grapheme', minLength: 1, maxLength: 140 }),
  description: fc.option(fc.string({ unit: 'binary' }), { nil: undefined }),
  inputSchema: fc.record({
    type: fc.constant('object'),
    properties: fc.dictionary(fc.string(), fc.constant({ type: 'string' }), { maxKeys: 3 }),
  }),
  annotations: fc.record({ readOnlyHint: flag, destructiveHint: flag, openWorldHint: flag }),
});

it('MCP: a tool gets a name that every vendor takes, and a hash that no order of keys changes', async () => {
  const turned = (value: unknown): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, one]) => [key, turned(one)]),
        )
      : value;
  await holds(
    fc.property(tool, (raw) => {
      const answer = answerOf(() => definition(raw, target));
      if ('code' in answer) {
        expect(answer.code).toBe('mcp.invalid_config');
        return;
      }
      const { name, hash, risk } = answer.value;
      expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(definition(turned(raw), target).hash).toBe(hash);
      expect(risk).toContain('execute');
      if (raw.annotations.readOnlyHint !== true) expect(risk).toContain('write');
    }),
  );
});

it('MCP: any list of tools is taken or refused with a code', async () => {
  const row = fc.oneof(fc.jsonValue(), tool, fc.record({ name: fc.constantFrom('a', 'b') }));
  await holds(
    fc.property(fc.array(row, { maxLength: 6 }), (rows) => {
      const answer = answerOf(() => catalogue(rows, target));
      if ('code' in answer)
        expect(['mcp.invalid_config', 'tool.name_conflict']).toContain(answer.code);
      else expect(new Set(answer.value.items.map((one) => one.name)).size).toBe(rows.length);
    }),
  );
});

it('MCP: a list ends, whatever the server names as the next page', async () => {
  const cursors = fc.array(fc.option(fc.constantFrom('', 'a', 'b', 'c', 'd'), { nil: undefined }), {
    minLength: 1,
    maxLength: 8,
  });
  const redactor = { containsSecret: () => false };
  await holds(
    fc.property(cursors, async (names) => {
      let asked = 0;
      const answer = await answerLater(() =>
        collectPages<number>(async () => {
          asked += 1;
          return { items: [asked], nextCursor: names[(asked - 1) % names.length] };
        }, redactor),
      );
      expect(asked).toBeLessThanOrEqual(5);
      if ('code' in answer) expect(answer.code).toBe('mcp.invalid_config');
      else expect(answer.value).toEqual(Array.from({ length: asked }, (_, at) => at + 1));
    }),
  );
});
