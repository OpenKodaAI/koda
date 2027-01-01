import { it } from 'vitest';
import type { PipelineView } from '@koda/contracts/entities/forge';
import {
  buildCrashEnvelope,
  type CrashReport,
  eventId,
  parseDsn,
} from '../../src/contracts/security/crash-envelope';
import { stages, workflowPath } from '../../src/core/forge/workflow';
import { answerOf, expect, fc, holds, textWith } from './support';

/** Two readers that take only what is on their list: a crash (L29 §5.9.2) and a workflow (L20 §5.9). */

const SECRET = 'S3CRET';
/** A text that nobody may see, inside of texts that look like the ones of the program. */
const private_ = fc
  .tuple(
    textWith([
      '\n',
      '    at run (',
      '/app/',
      'file:///app/',
      ':1:2)',
      'Error: ',
      '\\',
      '../',
      '.js',
    ]),
    fc.constantFrom(`${SECRET} `, ` ${SECRET}`, `/${SECRET} x/`, `${SECRET}\n`),
    textWith(['\n', '    at ', '(node:fs:1:2)', '/app/main.js:1:2', ')', ' ', 'TypeError']),
  )
  .map((parts) => parts.join(''));
const report = (over: Partial<CrashReport>): CrashReport => ({
  ...{ id: '01JM0CK0000000000056ZJ3WAJ', at: 1_700_000_000_000, process: 'core', uptimeMs: 5 },
  ...{ safeMode: false, fact: { kind: 'native', code: 11, program: '/app/koda', frames: [] } },
  build: {
    ...{ version: '1.0.0', channel: 'stable', track: 'signed', contractVersion: '0.12.0' },
    schemaVersion: null,
  },
  system: { platform: 'linux', release: '6.1.0', arch: 'x64', node: '24.1.0' },
  ...over,
});
const CODES = { 'core.internal': {}, 'rpc.timeout': {} };

it('crash: no text of an error, of a path or of the system leaves the computer', async () => {
  const facts = fc.record({
    ...{ name: private_, message: private_, stack: private_, code: private_, path: private_ },
    ...{ version: private_, offset: fc.oneof(fc.integer(), fc.double()), native: fc.boolean() },
  });
  await holds(
    fc.property(facts, ({ name, message, stack, code, path, version, offset, native }) => {
      const error = Object.assign(new Error(message), { code, name });
      error.stack = `${name}: ${message}\n${stack}`;
      const envelope = buildCrashEnvelope(
        report({
          fact: native
            ? { kind: 'native', code: offset, program: path, frames: [{ path: stack, offset }] }
            : { kind: 'error', error, root: '/app' },
          build: {
            version,
            channel: version,
            track: version,
            contractVersion: version,
            schemaVersion: version,
          },
          system: {
            platform: version,
            release: version,
            arch: version,
            node: version,
            electron: version,
          },
        }),
        CODES,
      );
      expect(envelope).not.toContain(SECRET);
      const [head = '', item = '', event = '', end] = envelope.split('\n');
      expect(end).toBe('');
      expect(JSON.parse(head)).toEqual({ event_id: eventId('01JM0CK0000000000056ZJ3WAJ') });
      expect(JSON.parse(item)).toMatchObject({ length: Buffer.byteLength(event) });
      expect(() => JSON.parse(event)).not.toThrow();
    }),
  );
});

it('crash: a code is told only when it is in the catalogue', async () => {
  await holds(
    fc.property(
      fc.oneof(fc.string(), fc.constantFrom(...Object.keys(CODES), 'toString')),
      (code) => {
        const error = Object.assign(new Error('text'), { code });
        const envelope = buildCrashEnvelope(
          report({ fact: { kind: 'error', error, root: '/app' } }),
          CODES,
        );
        const event = JSON.parse(envelope.split('\n')[2] ?? '') as {
          exception: { values: { value?: string }[] };
        };
        expect(event.exception.values[0]?.value).toBe(
          Object.hasOwn(CODES, code) ? code : undefined,
        );
      },
    ),
  );
});

it('crash: a value that throws when it is read, or is no error, still gives an envelope', async () => {
  const hostile = new Proxy(
    {},
    {
      get: () => {
        throw new Error('no');
      },
    },
  );
  await holds(
    fc.property(fc.oneof(fc.anything(), fc.constant(hostile)), (error) => {
      buildCrashEnvelope(report({ fact: { kind: 'error', error, root: '/app' } }), CODES);
    }),
  );
});

it('crash: an address of a server is taken in one form, and any other text is none', async () => {
  await holds(
    fc.property(
      textWith(['https://', 'http://', '@', '/', 'key', 'host.test', '1', ':', '..', '?', '#']),
      (dsn) => {
        const found = parseDsn(dsn);
        if (found)
          expect(found.url).toMatch(/^https:\/\/[^/@?#]+(?:\/[\w.-]+)*\/api\/\d+\/envelope\/$/);
      },
    ),
    5_000,
  );
});

type Jobs = PipelineView['stages'][number]['jobs'];
const job = (name: string) => ({ id: name, name, status: 'success' }) as unknown as Jobs[number];

it('workflow: a job stands after every job that it needs', async () => {
  const graph = fc
    .integer({ min: 1, max: 8 })
    .chain((size) =>
      fc.tuple(
        ...Array.from({ length: size }, (_, at) =>
          at === 0 ? fc.constant([] as number[]) : fc.uniqueArray(fc.nat(at - 1), { maxLength: 3 }),
        ),
      ),
    );
  await holds(
    fc.property(graph, (needs) => {
      const yaml = JSON.stringify({
        jobs: Object.fromEntries(
          needs.map((on, at) => [`job${at}`, { needs: on.map((n) => `job${n}`) }]),
        ),
      });
      const found = stages(
        yaml,
        needs.map((_, at) => job(`job${at}`)),
      );
      const place = new Map(found.flatMap((stage, at) => stage.jobs.map(({ name }) => [name, at])));
      expect(place.size).toBe(needs.length);
      for (const [at, on] of needs.entries())
        for (const before of on)
          expect(place.get(`job${before}`)).toBeLessThan(place.get(`job${at}`) ?? -1);
    }),
  );
});

it('workflow: any text is read or refused with a code', async () => {
  const signs = [
    'jobs:',
    '\n',
    '  ',
    'a:',
    ' b:',
    ' needs: ',
    '[a, b]',
    '&x ',
    '*x',
    '<<: ',
    '- ',
    '!!js ',
    '{',
    '}',
    '? ',
    '"',
    '|',
    'on: push',
  ];
  await holds(
    fc.property(textWith(signs), (yaml) => {
      const answer = answerOf(() => stages(yaml, [job('a')]));
      if ('code' in answer) expect(answer.code).toMatch(/^(?:forge|integrations|net)\./);
    }),
    3_000,
  );
});

it('workflow: a loop of needs, a deep value, many aliases and a file over the limit are refused', () => {
  const deep = `jobs: {a: {strategy: {matrix: ${'['.repeat(80)}${']'.repeat(80)}}}}`;
  const bomb = ['a: &a [x,x,x,x,x,x,x,x,x]']
    .concat(
      Array.from({ length: 8 }, (_, at) => {
        const [now, before] = [String.fromCharCode(98 + at), String.fromCharCode(97 + at)];
        return `${now}: &${now} [${Array.from({ length: 9 }, () => `*${before}`).join(',')}]`;
      }),
    )
    .concat('jobs: {a: {}}')
    .join('\n');
  const loop = 'jobs: {a: {needs: b}, b: {needs: a}}';
  const large = 'jobs: {a: {}}\n'.padEnd(524_289, '#');
  for (const yaml of [deep, bomb, loop, large])
    expect(
      answerOf(() => stages(yaml, [job('a')])),
      yaml.slice(0, 40),
    ).toHaveProperty('code');
  expect(answerOf(() => stages('jobs: {a: {}}\n'.padEnd(524_288, '#'), [job('a')]))).toHaveProperty(
    'value',
  );
});

it('workflow: the path of a file never leaves its folder', async () => {
  await holds(
    fc.property(
      textWith(['.github/workflows/', 'a', '.yml', '.yaml', '..', '/', '%2e', '?', '\n']),
      (path) => {
        if (workflowPath(path)) expect(path).toMatch(/^\.github\/workflows\/[^/?%]+$/);
      },
    ),
  );
});
