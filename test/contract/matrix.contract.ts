import { connectionMeta } from '@koda/contracts/connection-meta';
import { describe, expect, it, vi } from 'vitest';
import { loadMockCore } from './transport';
import { validatingClient } from './validating-client';
import { contextDataMeta } from '@koda/contracts/context-data-meta';
import {
  m4,
  m5,
  m6,
  answered,
  coverageRows,
  unanswered,
  type ContractMeta,
  type RunCase,
} from './matrix';

describe('contract coverage accounting (L28 §5.4)', () => {
  it('counts passed helper calls and separates setup, skipped and failed tests from evidence', () => {
    const call = { leg: 'mock', path: 'p', result: 'output' } as const;
    const cases: RunCase[] = [
      { state: 'passed', file: 'calls', calls: [call, call] },
      ...(['setup', 'skipped', 'failed'] as const).map((state) => ({
        state,
        file: 'other',
        calls: [{ ...call, leg: 'real' as const }],
      })),
    ];
    const [row] = coverageRows(['p'], cases);
    expect(row?.mock).toMatchObject({ called: 2, validated: 2, files: ['calls'] });
    expect(row?.real).toMatchObject({ called: 0, validated: 0, files: [], setup: 1, ignored: 2 });
  });

  it('distinguishes open streams, checked frames, valid rejections and missing handlers', () => {
    const rows = coverageRows(
      ['stream', 'command', 'negative', 'absent'],
      [
        {
          state: 'passed',
          file: 'suite',
          calls: [
            { leg: 'real', path: 'stream', result: 'open' },
            { leg: 'mock', path: 'stream', result: 'frame' },
            { leg: 'mock', path: 'command', result: 'output' },
            { leg: 'real', path: 'negative', result: 'error', code: 'rpc.forbidden' },
            { leg: 'mock', path: 'absent', result: 'missing' },
          ],
        },
      ],
    );
    const row = (name: string) => rows.find(({ path }) => path === name);
    expect(row('stream')?.real).toMatchObject({ called: 1, validated: 0, open: 1 });
    expect(row('stream')?.mock).toMatchObject({ called: 1, validated: 1, frames: 1 });
    expect(row('command')?.mock.validated).toBe(1);
    expect(row('negative')?.real).toMatchObject({
      called: 1,
      validated: 0,
      errors: ['rpc.forbidden'],
    });
    expect(row('absent')?.mock.called).toBe(0);
    expect(rows.filter(({ real }) => answered(real)).map(({ path }) => path)).toEqual(['negative']);
  });
});

it('L28 §5.4: names what no case answered, and lets the mock leave out what only a phone calls', () => {
  const answer = (leg: 'mock' | 'real', path: string) => ({ leg, path, result: 'output' as const });
  const calls = [
    ...[answer('real', 'hosts.list'), answer('mock', 'hosts.list')],
    ...[answer('real', 'hosts.get'), answer('mock', 'hosts.forget')],
    answer('real', 'remote.verify'),
  ];
  const paths = [
    'hosts.list',
    'hosts.get',
    'hosts.forget',
    'remote.verify',
    'remote.push.subscribe',
  ];
  const rows = coverageRows(paths, [{ state: 'passed', file: 'suite', calls }]);
  expect(unanswered(rows)).toEqual(['hosts.forget', 'hosts.get', 'remote.push.subscribe']);
});

it.each([
  ['memory.create', 'memory.duplicate'],
  ['storage.restore', 'core.no_host'],
] as const)(
  'L28 §5.4 gives no credit for a missing %s procedure even when it returns a typed error',
  (path, refusal) => {
    const rows = coverageRows(
      [path],
      [
        {
          state: 'passed',
          file: 'suite',
          calls: [
            { leg: 'real', path, result: 'error', code: 'rpc.not_found' },
            { leg: 'mock', path, result: 'error', code: refusal },
          ],
        },
      ],
    );
    expect(rows.filter(({ mock }) => answered(mock))).toHaveLength(1);
    expect(rows.filter(({ real }) => answered(real))).toHaveLength(0);
  },
);

it('L28 §5.4: an unknown row is an answer only from a backend that offers the procedure', async ({
  onTestFinished,
  task,
}) => {
  const { createMockCore } = await loadMockCore();
  const core = createMockCore({ params: new URLSearchParams('live=off&seed=empty') });
  onTestFinished(() => core.dispose());
  const { client } = validatingClient(core.client, 'mock');
  const workerId = 'run_01JM0CK00000000000000000ZZ';
  await expect(client.workers.stop({ workerId })).rejects.toMatchObject({ code: 'rpc.not_found' });
  const seen: ContractMeta = task.meta;
  const calls = seen.rpcCalls ?? [];
  expect(calls).toEqual([
    { leg: 'mock', path: 'workers.stop', result: 'error', code: 'rpc.not_found', offered: true },
  ]);
  const cases = (rows: typeof calls): RunCase[] => [
    { state: 'passed', file: 'suite', calls: rows },
  ];
  const [offered] = coverageRows(['workers.stop'], cases(calls));
  const [absent] = coverageRows(
    ['workers.stop'],
    cases(calls.map(({ offered: _, ...call }) => call)),
  );
  expect(offered && answered(offered.mock)).toBe(true);
  expect(absent && answered(absent.mock)).toBe(false);
});

it('L28 §5.4 reports the complete context and storage surface on both legs', () => {
  expect(m4).toEqual(
    new Set([...Object.keys(contextDataMeta), 'storage.importAgents', 'storage.recount']),
  );
});

it('L28 §5.4 identifies every M5 cell without credit for absent or unread procedures', () => {
  expect(m5).toEqual(new Set(Object.keys(connectionMeta)));
  expect(m5.size).toBe(55);
  for (const row of coverageRows(m5, [])) {
    expect(row.mock.m5 && row.real.m5).toBe(true);
    expect(answered(row.mock) || answered(row.real)).toBe(false);
  }
});

it('L28 AC 2 rejects an injected mock listServers reply missing its required items', async ({
  onTestFinished,
}) => {
  const { createMockCore } = await loadMockCore();
  const core = createMockCore({ params: new URLSearchParams('live=off&seed=empty') });
  onTestFinished(() => core.dispose());
  const list = vi.spyOn(core.client.mcp, 'listServers');
  const { client } = validatingClient(core.client, 'mock');
  const good = await client.mcp.listServers({});
  expect(good.items).toEqual([]);
  const broken = { ...good };
  expect(Reflect.deleteProperty(broken, 'items')).toBe(true);
  list.mockResolvedValueOnce(broken);
  await expect(client.mcp.listServers({})).rejects.toMatchObject({
    name: 'ContractViolation',
    path: 'mcp.listServers',
    side: 'output',
  });
  expect(await client.mcp.listServers({})).toEqual(good);
  expect(list).toHaveBeenCalledTimes(3);
});

it('L28 §5.4 requires a validated response or domain refusal for each M6 entry', () => {
  expect(m6.size).toBe(89);
  const stubs: RunCase = {
    file: 'missing',
    state: 'passed',
    calls: [...m6].map((path) => ({ leg: 'real', path, result: 'error', code: 'rpc.not_found' })),
  };
  for (const row of coverageRows(m6, [stubs])) {
    expect(row.real.called).toBe(1);
    expect(row.mock.m6 && row.real.m6).toBe(true);
    expect(answered(row.mock) || answered(row.real)).toBe(false);
  }
});
