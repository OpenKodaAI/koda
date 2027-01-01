import type { FixtureToolData } from './fixture';

/**
 * The M3 fixture tools (`test/fixtures/tools`, M3 breakdown §2.6) as data the Core can register in
 * test builds (`__KODA_TEST_HOOKS__`) so scripted runs reach a tool of every risk class. The Core
 * never imports `test/`; `fixture-tools.test.ts` keeps this list equal to `FIXTURE_TOOLS`.
 * Compose references it only inside a `__KODA_TEST_HOOKS__` branch, so release builds drop it.
 */

const anyInput = { type: 'object', additionalProperties: true } as const;

const ofClass = (cls: FixtureToolData['classes'][number]): FixtureToolData => ({
  name: `fixture_${cls}`,
  description: `Fixture tool of class ${cls}; echoes its input.`,
  classes: [cls],
  inputSchema: anyInput,
  behaviour: { kind: 'echo' },
});

export const FIXTURE_TOOL_DATA: readonly FixtureToolData[] = [
  ofClass('read'),
  ofClass('write'),
  ofClass('execute'),
  ofClass('network'),
  ofClass('send'),
  ofClass('spend'),
  ofClass('delete'),
  ofClass('publish'),
  {
    name: 'fixture_inert',
    description: 'Fixture tool with no class (inert).',
    classes: [],
    inputSchema: anyInput,
    behaviour: { kind: 'echo' },
  },
  {
    name: 'fixture_slow',
    description: 'Fixture tool that sleeps on the injected clock.',
    classes: ['read'],
    inputSchema: anyInput,
    behaviour: { kind: 'sleep', ms: 60_000 },
  },
  {
    name: 'fixture_send_slow',
    description:
      'Fixture send tool whose first execution sleeps past its timeout (outcome unknown, L06 AC 50); running the same call again echoes.',
    classes: ['send'],
    inputSchema: anyInput,
    behaviour: { kind: 'sleep', ms: 60_000, once: true },
  },
  {
    name: 'fixture_fail',
    description: 'Fixture tool that always fails.',
    classes: ['read'],
    inputSchema: anyInput,
    behaviour: { kind: 'fail', errorCode: 'tool.unavailable' },
  },
  {
    name: 'fixture_crash',
    description: 'Fixture tool that exits the Core process (L06 AC 40, real-process tests only).',
    classes: ['execute'],
    inputSchema: anyInput,
    behaviour: { kind: 'exit', code: 137 },
  },
];
