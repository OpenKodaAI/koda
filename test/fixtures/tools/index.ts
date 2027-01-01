/**
 * Fixture tools (M3 breakdown §2.6), registered only in test builds: one per tool class, a
 * `send` tool in the remote-effect set and a `crash` tool that exits the process (L06 AC 40).
 * Declared as data so T's registry adapts them to its `ToolSpec` without this file importing the
 * Core. Names follow L08 §5.1 (`^[a-z][a-z0-9_]{0,63}$`); `fixture_` keeps them apart from natives.
 */

export type FixtureToolBehaviour =
  | { kind: 'echo' }
  | { kind: 'fail'; errorCode: string }
  /** `once`: only the first execution of a call (step id) sleeps; running it again echoes. */
  | { kind: 'sleep'; ms: number; once?: boolean }
  | { kind: 'exit'; code: number };

export interface FixtureTool {
  name: string;
  description: string;
  classes: readonly (
    'read' | 'write' | 'execute' | 'network' | 'send' | 'spend' | 'delete' | 'publish' | 'computer'
  )[];
  /** JSON Schema 2020-12 of the input. */
  inputSchema: Record<string, unknown>;
  behaviour: FixtureToolBehaviour;
}

const anyInput = { type: 'object', additionalProperties: true } as const;

const ofClass = (cls: FixtureTool['classes'][number]): FixtureTool => ({
  name: `fixture_${cls}`,
  description: `Fixture tool of class ${cls}; echoes its input.`,
  classes: [cls],
  inputSchema: anyInput,
  behaviour: { kind: 'echo' },
});

export const FIXTURE_TOOLS: readonly FixtureTool[] = [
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
