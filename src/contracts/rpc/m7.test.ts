import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import * as fixtures from '../entities/m7-entities.fixtures';
import { M7_IDS as ids } from '../entities/m7-entities.fixtures';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import type { Principal } from '../principal';
import { contract } from './index';
import { meta } from './meta';

const all: Record<string, ProcedureMeta> = meta;
const m7 = Object.entries(all).filter(([, m]) => m.since === '0.8');
const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';

function schemas(path: string) {
  let node: unknown = contract;
  for (const key of path.split('.')) node = (node as Record<string, unknown>)[key];
  if (!isContractProcedure(node)) throw new TypeError(`${path} is not a procedure`);
  const { inputSchema, outputSchema } = node['~orpc'];
  if (!inputSchema || !outputSchema) throw new TypeError(`${path} has no schemas`);
  return { input: inputSchema['~standard'], output: outputSchema['~standard'] };
}
const accepts = async (path: string, value: unknown) =>
  !(await schemas(path).input.validate(value)).issues;
const answers = async (path: string, value: unknown) =>
  !(await schemas(path).output.validate(value)).issues;

const scheduled = { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' };
const draft = {
  name: 'Morning triage',
  agentId: ids.agent,
  prompt: 'Read the new issues.',
  trigger: scheduled,
};
const task = { id: ids.task };
const auto = { id: ids.automation };
const change = { changeSeq: 4 };

describe('the M7 contract (contract 0.8)', () => {
  it('has 24 queries and 71 commands: 70 open to a device, 11 after a yes, 14 only here', () => {
    const count = (test: (m: ProcedureMeta) => boolean) => m7.filter(([, m]) => test(m)).length;
    expect(m7).toHaveLength(95);
    expect({
      query: count((m) => m.kind === 'query'),
      command: count((m) => m.kind === 'command'),
      local: count((m) => m.access === 'local-only'),
      remote: count((m) => m.access === 'remote-allowed'),
      approval: count((m) => m.access === 'remote-with-approval'),
    }).toEqual({ query: 24, command: 71, local: 14, remote: 70, approval: 11 });
  });

  it('keeps every stop working while the Core leaves and the disk is full', () => {
    for (const path of ['tasks.stop', 'automations.cancelRun', 'workers.stop', 'workers.cancel'])
      expect(resolveMeta(all[path] ?? fail(path)), path).toMatchObject({
        idempotent: true,
        allowedWhileDraining: true,
        allowedAtCriticalDisk: true,
      });
  });

  it('refuses unknown fields everywhere', async () => {
    for (const [path] of m7) {
      const { issues } = await schemas(path).input.validate({ notAField: 1 });
      expect(
        issues?.some((issue: { message: string }) => /unrecognized/i.test(issue.message)),
        path,
      ).toBe(true);
    }
  });
});

describe('access that depends on the input (L17 §3.2, L18 §3.2, §4.1)', () => {
  const tag = (path: string, input: unknown, stored?: unknown) =>
    resolveMeta(all[path] ?? fail(path)).accessFor?.(input, stored, DEVICE);

  it('depends on it in exactly these', () => {
    expect(m7.filter(([, m]) => m.accessFor).map(([path]) => path)).toEqual([
      'tasks.resolveConflict',
      'automations.create',
      'automations.update',
      'automations.setEnabled',
      'routines.create',
      'routines.update',
    ]);
  });

  it('lets a device write an ordinary automation or routine', () => {
    for (const owner of ['automations', 'routines']) {
      expect(tag(`${owner}.create`, draft)).toBe('remote-allowed');
      expect(tag(`${owner}.update`, { id: ids.automation, patch: { name: 'New' } })).toBe(
        'remote-allowed',
      );
    }
  });

  it('keeps a program, a stranger’s payload and vouching for an agent on this computer', () => {
    const local: Record<string, unknown>[] = [
      { precheck: { argv: ['node', 'check.js'] } },
      { precheck: null },
      { trigger: { kind: 'webhook', payloadIsRequest: true } },
      { confirmAuthor: true },
    ];
    for (const fields of local)
      for (const owner of ['automations', 'routines']) {
        expect(tag(`${owner}.create`, { ...draft, ...fields })).toBe('local-only');
        // One such field decides for the whole patch, whatever harmless fields go with it.
        const patch = { name: 'New', description: 'Same', ...fields };
        expect(tag(`${owner}.update`, { id: ids.automation, patch })).toBe('local-only');
      }
    const off = { trigger: { kind: 'webhook', payloadIsRequest: false }, confirmAuthor: false };
    expect(tag('automations.update', { id: ids.automation, patch: off })).toBe('remote-allowed');
  });

  it('turns imported text on only here, and turns anything off from anywhere', () => {
    const set = (enabled: boolean, stored?: unknown) =>
      tag('automations.setEnabled', { ...auto, enabled }, stored);
    expect(set(true, { ...auto, pausedReason: 'user' })).toBe('remote-allowed');
    expect(set(true, { ...auto, pausedReason: null })).toBe('remote-allowed');
    expect(set(true, { ...auto, pausedReason: 'import' })).toBe('local-only');
    expect(set(true, { id: ids.routine, pausedReason: null })).toBe('local-only');
    expect(set(true)).toBe('local-only');
    expect(set(false)).toBe('remote-allowed');
  });

  it('asks before a conflict releases held text', () => {
    const keep = (side: string, stored?: unknown) =>
      tag('tasks.resolveConflict', { ...task, field: 'title', keep: side }, stored);
    expect(keep('upstream')).toBe('remote-allowed');
    expect(keep('koda', { held: false })).toBe('remote-allowed');
    expect(keep('koda', { held: true })).toBe('remote-with-approval');
    expect(keep('koda')).toBe('remote-with-approval');
  });
});

describe('bounds and shapes', () => {
  const cases: [path: string, good: object, bad: object[]][] = [
    ['tasks.list', { limit: 500, sort: 'rank' }, [{ limit: 501 }, { limit: 0 }, { sort: 'name' }]],
    ['tasks.byKey', { keys: ['KODA-1'] }, [{ keys: Array(51).fill('KODA-1') }, { keys: ['x'] }]],
    [
      'tasks.create',
      { title: 'Fix', status: 'backlog', assigneeAgentId: 'lead', start: true },
      [{}, { title: '' }, { title: 'Fix', status: 'backlog', stateId: 'backlog' }],
    ],
    [
      'tasks.update',
      { ...task, expectedVersion: 3, patch: { waitingReason: null, dueAt: null } },
      [
        { ...task, patch: { waitingReason: 'Mine' } },
        { ...task, patch: { status: 'backlog', stateId: 'backlog' } },
        { ...task, expectedVersion: 0, patch: {} },
      ],
    ],
    ['tasks.comment', { ...task, text: 'x'.repeat(50_000) }, [{ ...task, text: '' }]],
    [
      'tasks.addLink',
      { ...task, kind: 'url', label: 'Docs', href: 'https://example.com' },
      [{ ...task, kind: 'url', label: 'Docs', href: '' }],
    ],
    [
      'tasks.resolvePush',
      { ...task, action: 'push', edited: { field: 'comment', value: 'Better' } },
      [
        { ...task, action: 'discard', edited: { field: 'comment', value: 'Better' } },
        { ...task, action: 'push', outboxIds: [] },
      ],
    ],
    ['automations.runs', { ...auto, limit: 100 }, [{ ...auto, limit: 101 }, { id: ids.task }]],
    [
      'automations.create',
      draft,
      [
        { ...draft, name: '' },
        { ...draft, trigger: { kind: 'x' } },
      ],
    ],
    ['automations.delete', auto, [{ id: ids.routine }]],
    ['routines.delete', { id: ids.routine }, [auto]],
    ['automations.setEnabled', { id: ids.routine, enabled: true }, [{ ...auto, enabled: 1 }]],
    [
      'automations.runNow',
      { ...auto, payload: { issue: { title: 'x' } } },
      [{ ...auto, payload: 'x'.repeat(70_000) }],
    ],
    ['automations.upcoming', { count: 20 }, [{ count: 21 }]],
    [
      'notifications.setPresence',
      {
        windowId: 'main',
        focused: true,
        visibleRoute: '/tasks',
        lastInputAt: '2026-12-29T08:58:00.000Z',
      },
      [{ windowId: 'main', focused: true }],
    ],
  ];

  it.each(cases)('%s', async (path, good, bad) => {
    expect(await accepts(path, good)).toBe(true);
    for (const value of bad) expect(await accepts(path, value), JSON.stringify(value)).toBe(false);
  });

  it('answers with whole entities, `changeSeq` after a command and a cursor on a page', async () => {
    const page = (item: object) => ({ items: [item], nextCursor: null });
    const good: [string, object][] = [
      ['tasks.list', page(fixtures.taskFixture)],
      ['tasks.get', fixtures.taskFixture],
      ['tasks.update', { value: fixtures.taskFixture, ...change }],
      ['tasks.byKey', {}],
      ['workflow.get', fixtures.workflowFixture],
      ['taskSources.create', { value: fixtures.taskSourceFixture, ...change }],
      ['automations.runs', page(fixtures.automationRunFixture)],
      ['automations.runNow', { value: { runId: ids.automationRun }, ...change }],
    ];
    for (const [path, value] of good) expect(await answers(path, value), path).toBe(true);
    expect(await answers('tasks.update', fixtures.taskFixture)).toBe(false);
    expect(await answers('tasks.list', { items: [fixtures.taskFixture] })).toBe(false);
  });
});

function fail(path: string): never {
  throw new Error(`no metadata for ${path}`);
}
