import { describe, expect, it } from 'vitest';
import { BUDGETS, RUN_JOBS } from './budgets';
import { judge } from './gate';
import { annotation, issueText, planIssues, table } from './report';
import { collect, missing, row, RunSchema, type Run } from './result';
import { addRun, alarms, HISTORY_MAX, type History } from './trend';

const run = (over: Partial<Run> = {}): Run => ({
  runner: 'ci-linux',
  machine: 'linux x64',
  commit: 'abc',
  at: '2027-01-01T00:00:00.000Z',
  load: 1,
  rows: BUDGETS.filter((part) => RUN_JOBS.includes(part.job)).map((part) =>
    row(part.id, part.limit, 20),
  ),
  counters: { 'settings.set.statements': 4 },
  others: [],
  ...over,
});
const baseline = { runner: 'ci-linux', counters: { 'settings.set.statements': 4 } };

describe('the gate of a perf run', () => {
  it('names every budget of the document once', () => {
    const ids = BUDGETS.map((part) => part.id);
    expect(new Set(ids).size).toBe(ids.length);
    const budgets = new Set(ids.map((id) => Number(id.slice(1).split('.')[0])));
    expect([...budgets].sort((a, b) => a - b)).toEqual(Array.from({ length: 29 }, (_, i) => i + 1));
  });

  it('L27 AC 1: a missing id fails the job, and each job owes its own ids', () => {
    expect(judge(run(), baseline, RUN_JOBS)).toEqual({ failures: [], misses: [] });
    const without = run({ rows: run().rows.filter(({ id }) => id !== 'B18.p95') });
    expect(judge(without, baseline, RUN_JOBS).failures).toEqual(['B18.p95: no result']);
    expect(missing(run().rows, ['pwa'])).toEqual(['B20.shell', 'B20.inbox']);
    expect(missing(run().rows, ['ssh'])).toEqual(['B26.connect', 'B26.exec', 'B26.read']);
    expect(missing(run().rows, ['soak'])).toEqual(['B27.core', 'B27.renderer']);
    expect(missing(run().rows, ['release'])).toEqual(['B29.capture']);
    expect(() => row('B99.nothing', 1, 1)).toThrow('no budget');
  });

  it('fails for a counter over its budget and only reports a time over its budget', () => {
    const rows = run().rows.map((one) =>
      one.id === 'B9.nodes'
        ? { ...one, value: 3_001 }
        : one.id === 'B3.ready'
          ? { ...one, value: 900 }
          : one,
    );
    expect(judge(run({ rows }), baseline, RUN_JOBS)).toEqual({
      failures: ['B9.nodes: 3001 count, budget 3000'],
      misses: ['B3.ready: 900 ms, budget 400'],
    });
  });

  it('L27 AC 6: one more statement fails until the baseline has it', () => {
    const more = run({ counters: { 'settings.set.statements': 5 } });
    expect(judge(more, baseline, RUN_JOBS).failures).toEqual([
      'settings.set.statements: 5, baseline 4',
    ]);
    const reviewed = { runner: 'ci-linux', counters: { 'settings.set.statements': 5 } };
    expect(judge(more, reviewed, RUN_JOBS).failures).toEqual([]);
    expect(judge(run({ counters: {} }), baseline, RUN_JOBS).failures).toHaveLength(1);
    expect(judge(run({ counters: { new: 1 } }), baseline, RUN_JOBS).failures).toHaveLength(2);
  });

  it('writes a table with the misses in it', () => {
    const one = run({
      rows: [row('B3.ready', 900, 20)],
    });
    expect(RunSchema.parse(JSON.parse(JSON.stringify(one)))).toEqual(one);
    expect(table(one)).toContain(
      '| B3.ready | Core ready after its process started, p95 | 900 | ≤ 400 ms | timing | 20 | indicative: **over** |',
    );
  });
});

describe('the table for the release checklist', () => {
  it('L27 AC 14: says first where it ran, and gives a verdict only for a reference machine', () => {
    const rows = [row('B3.ready', 300, 20), row('B2.p50', 900, 20), row('B9.nodes', 2_000, 1)];
    const hosted = table(run({ runner: 'hosted-mac', machine: 'darwin 24 arm64', rows }));
    expect(hosted.split('\n')[0]).toBe(
      'Indicative: measured on hosted-mac (darwin 24 arm64), which is not a reference machine of L27 §5.1.',
    );
    expect(hosted.match(/timing .*$/gm)).toEqual([
      'timing | 20 | indicative: within |',
      'timing | 20 | indicative: **over** |',
    ]);
    // The number of rows of a list is the same on each computer.
    expect(hosted).toContain('counter | 1 | met |');
    const reference = table(run({ runner: 'ref-mac', machine: 'darwin 24 arm64', rows }));
    expect(reference.split('\n')[0]).toContain('a reference machine of L27 §5.1');
    expect(reference).toContain('timing | 20 | met |');
    expect(reference).not.toMatch(/ndicative/);
  });
});

describe('the lines of the measurements', () => {
  it('makes the parts of a run from them and refuses a line it does not know', () => {
    const lines = [
      { row: { id: 'B18.p50', value: 1.23456, n: 500 } },
      { counter: { name: 'settings.set.rows', value: 3 } },
      { other: { name: 'search', value: 12, unit: 'ms', budget: 50 } },
    ].map((line) => JSON.stringify(line));
    expect(collect(lines)).toEqual({
      rows: [{ id: 'B18.p50', kind: 'timing', unit: 'ms', value: 1.235, n: 500 }],
      counters: { 'settings.set.rows': 3 },
      others: [{ name: 'search', value: 12, unit: 'ms', budget: 50 }],
    });
    expect(() => collect(['{"row":{"id":"B18.p50","value":null,"n":1}}'])).toThrow();
  });
});

describe('the trend of a metric', () => {
  const history = (worse: number): History => ({
    runner: 'ci-linux',
    metrics: {
      'B3.ready': [
        ...Array.from({ length: 10 }, () => 200),
        ...Array.from({ length: 10 }, () => 200 * worse),
      ],
    },
  });

  it('L27 AC 2: 35 % slower posts a warning and fails nothing, and 25 % is no alarm', () => {
    const [alarm] = alarms(history(1.35));
    expect(alarm).toMatchObject({ id: 'B3.ready', before: 200, now: 270 });
    expect(alarm && annotation(alarm)).toBe(
      '::warning title=perf-trend B3.ready::B3.ready is 35 % worse: median 270 after 200',
    );
    expect(alarms(history(1.25))).toEqual([]);
    expect(judge(run(), baseline, RUN_JOBS).failures).toEqual([]);
  });

  it('compares nothing with zero, which a measurement that did not work wrote', () => {
    const { metrics } = history(0);
    const values = metrics['B3.ready'] ?? [];
    for (const one of [values, values.toReversed()])
      expect(alarms({ runner: 'ci-linux', metrics: { 'B3.ready': one } })).toEqual([]);
  });

  it('waits for twenty runs and keeps thirty', () => {
    let kept: History = { runner: 'ci-linux', metrics: {} };
    for (let i = 0; i < 40; i++) {
      kept = addRun(kept, run({ rows: [row('B3.ready', i, 20), row('B9.nodes', 1, 1)] }));
      if (i === 18) expect(alarms(kept)).toEqual([]);
    }
    expect(kept.metrics['B3.ready']).toHaveLength(HISTORY_MAX);
    expect(kept.metrics['B3.ready']?.at(-1)).toBe(39);
    expect(kept.metrics).not.toHaveProperty('B9.nodes');
  });

  it('reads frames per second the other way round', () => {
    const fps = {
      runner: 'x',
      metrics: {
        'B6.fps': [
          ...Array.from({ length: 10 }, () => 60),
          ...Array.from({ length: 10 }, () => 40),
        ],
      },
    };
    expect(alarms(fps)).toEqual([]);
    expect(alarms(fps, new Set(['B6.fps']))).toHaveLength(1);
  });
});

it('writes to the open issue of a metric and opens one for the others', () => {
  const found = [
    { id: 'B3.ready', before: 200, now: 270, by: 0.35 },
    { id: 'B7.paint', before: 40, now: 60, by: 0.5 },
  ];
  const plan = planIssues(found, [{ number: 12, title: 'perf-trend: B7.paint' }]);
  expect(plan.map(({ title, number }) => [title, number])).toEqual([
    ['perf-trend: B3.ready', undefined],
    ['perf-trend: B7.paint', 12],
  ]);
  expect(issueText({ id: 'B3.ready', before: 200, now: 270, by: 0.35 }, '7')).toContain(
    '35 % worse',
  );
});
