import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { M7_IDS as ids } from '@koda/contracts/entities/m7-entities.fixtures';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { toolHarness } from '../testing/harness';
import { WORK_TOOL_DECLARATIONS, WORK_TOOL_NAMES, workTools } from './catalogue';
import { workToolInputs, type WorkToolName } from './inputs';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const accepts = (name: WorkToolName, value: unknown) =>
  workToolInputs[name].safeParse(value).success;
const schedule = { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' };
const routine = { name: 'Morning', instruction: 'Read the issues.', trigger: schedule };
const task = { task_id: ids.task };

describe('the task, routine, channel and delegation tools (L08 §5.10)', () => {
  it('declares 16 with their classes', () => {
    const ofClass = (cls: string) =>
      WORK_TOOL_NAMES.filter(
        (name) => (WORK_TOOL_DECLARATIONS[name].classes[0] ?? 'inert') === cls,
      );
    expect(WORK_TOOL_NAMES).toHaveLength(16);
    expect(ofClass('read')).toEqual(['task_list', 'task_get', 'routine_list']);
    expect(ofClass('write')).toEqual([
      'task_create',
      'task_update',
      'task_comment',
      'routine_create',
      'routine_update',
      'routine_delete',
      'routine_run_now',
    ]);
    expect(ofClass('inert')).toHaveLength(6);
    expect(
      WORK_TOOL_NAMES.filter((name) => WORK_TOOL_DECLARATIONS[name].persistence === 'routine'),
    ).toEqual(['routine_create', 'routine_update', 'routine_delete']);
  });

  it('offers a tool only once its owner exists, and only to the runs the owner names', () => {
    const h = toolHarness(t);
    const ctx = {
      runId: h.runId,
      sessionId: h.sessionId,
      agentId: h.agentId,
      visible: ['read', 'write'] as const,
      tainted: false,
      contextWindow: 200_000,
    };
    expect(workTools({})).toEqual([]);
    expect(h.registry.list().filter((tool) => tool.name in workToolInputs)).toEqual([]);

    const execute = () => Promise.resolve({ output: { ok: true } });
    const owners = { task_get: { execute }, channel_assign: { available: () => false, execute } };
    for (const spec of workTools(owners)) h.registry.register(spec);
    h.registry.sync();
    expect(h.registry.exposed(ctx).names).toEqual(['task_get']);
  });

  it('L17 §5.12: hands the card of a new task to the session log', async () => {
    const card = { type: 'task' as const, taskId: ids.task };
    const [spec] = workTools({
      task_create: { execute: () => Promise.resolve({ output: { ok: true }, blocks: [card] }) },
    });
    const h = toolHarness(t, { specs: spec ? [spec] : [] });
    const result = await h.pipeline.run(
      h.call('task_create', { title: 'Check the backup' }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ status: 'done', blocks: [card] });
  });

  it('gives the owner the parsed input', async () => {
    const seen: unknown[] = [];
    const [spec] = workTools({
      delegate: {
        execute(input) {
          seen.push(input);
          return Promise.resolve({ output: null });
        },
      },
    });
    const h = toolHarness(t, { specs: spec ? [spec] : [] });
    await h.pipeline.run(
      h.call('delegate', { instruction: ' Look ' }),
      new AbortController().signal,
    );
    expect(seen).toEqual([{ instruction: 'Look', wait: false }]);
  });
});

describe('the inputs', () => {
  const cases: [name: WorkToolName, good: object, bad: object[]][] = [
    ['task_create', { title: 'Fix', labels: ['bug'] }, [{}, { title: 'Fix', start: true }]],
    [
      'task_update',
      { ...task, assignee_agent_id: null, subtasks: [{ title: 'One', done: false }] },
      [{ title: 'Fix' }, { ...task, waiting_reason: 'x'.repeat(501) }],
    ],
    [
      'task_comment',
      { ...task, text: 'x'.repeat(10_000) },
      [{ ...task, text: 'x'.repeat(10_001) }],
    ],
    ['task_list', { filter: { priorities: ['high'] } }, [{ filter: { owner: 'me' } }]],
    ['task_get', task, [{ task_id: ids.run }]],
    ['routine_list', {}, [{ agent_id: ids.agent }]],
    [
      'routine_create',
      routine,
      [
        { ...routine, precheck: { argv: ['x'] } },
        { ...routine, trigger: { kind: 'webhook', payloadIsRequest: true } },
      ],
    ],
    [
      'routine_update',
      { routine_id: ids.routine, name: 'Evening' },
      [
        { name: 'Evening' },
        { routine_id: ids.automation },
        { routine_id: ids.routine, enabled: true },
      ],
    ],
    ['routine_delete', { routine_id: ids.routine }, [{}]],
    ['routine_run_now', { routine_id: ids.routine }, [{ routine_id: ids.routine, payload: {} }]],
    [
      'channel_assign',
      { agentId: ids.agent, instruction: 'Look', synthesize: true },
      [{ agentId: ids.agent, instruction: 'x'.repeat(8_001) }],
    ],
    ['channel_transfer', { agentId: ids.agent, note: 'Yours' }, [{ agentId: ids.agent }]],
    ['channel_reply', { markdown: 'x'.repeat(8_000) }, [{ markdown: 'x'.repeat(8_001) }]],
    ['channel_result', { markdown: 'Done' }, [{ markdown: '' }]],
    ['channel_cancel', { workerId: ids.run, reason: 'Not needed' }, [{ workerId: ids.run }]],
    [
      'delegate',
      { agent_id: ids.agent, instruction: 'Look', label: 'x'.repeat(60), on: 'host', wait: true },
      [{ instruction: '' }, { instruction: 'Look', label: 'x'.repeat(61) }],
    ],
  ];

  it('covers every tool', () => {
    expect(cases.map(([name]) => name)).toEqual(WORK_TOOL_NAMES);
  });

  it.each(cases)('%s', (name, good, bad) => {
    expect(accepts(name, good)).toBe(true);
    for (const value of bad) expect(accepts(name, value), JSON.stringify(value)).toBe(false);
  });
});
