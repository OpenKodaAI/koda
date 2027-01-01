import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as views from '../views';
import {
  type AgentStats,
  AutomationDraftSchema,
  AutomationPatchSchema,
  AutomationRunSchema,
  AutomationSchema,
  BridgePairingsSchema,
  ChannelMembersSchema,
  EventCatalogSchema,
  EventSubscriptionSchema,
  InboxDecisionSchema,
  MessageMatchSchema,
  RoutineSchema,
  SearchHitSchema,
  TaskEventCodeSchema,
  TaskSchema,
  TaskSourceLinkSchema,
  TaskWorkflowSchema,
  TriggerInputSchema,
  WorkerSchema,
  type Automation,
  type AutomationRun,
  type Routine,
  type Task,
  type TaskWorkflow,
} from '.';
import * as fixtures from './m7-entities.fixtures';

const { M7_IDS: ids } = fixtures;

/** An optional field without its `undefined`, as `provider.test.ts` compares views. */
type Defined<T> = T extends readonly (infer U)[]
  ? Defined<U>[]
  : T extends object
    ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> }
    : T;

describe('M7 entities survive a round trip', () => {
  it.each([
    ['task', TaskSchema, fixtures.taskFixture],
    ['workflow', TaskWorkflowSchema, fixtures.workflowFixture],
    ['task source', TaskSourceLinkSchema, fixtures.taskSourceFixture],
    ['automation run', AutomationRunSchema, fixtures.automationRunFixture],
    ['automation', AutomationSchema, fixtures.automationFixture],
    ['routine', RoutineSchema, fixtures.routineFixture],
    ['event catalogue', EventCatalogSchema, fixtures.eventCatalogFixture],
    ['event subscription', EventSubscriptionSchema, fixtures.eventSubscriptionFixture],
    ['bridge pairings', BridgePairingsSchema, fixtures.bridgePairingsFixture],
    ['channel members', ChannelMembersSchema, fixtures.channelMembersFixture],
    ['worker', WorkerSchema, fixtures.workerFixture],
    ['message match', MessageMatchSchema, fixtures.messageMatchFixture],
  ])('%s', (_name, schema, value) => {
    expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it('refuses a field nobody declared', () => {
    expect(TaskSchema.safeParse({ ...fixtures.taskFixture, secret: 'x' }).success).toBe(false);
    expect(WorkerSchema.safeParse({ ...fixtures.workerFixture, extra: 1 }).success).toBe(false);
  });
});

describe('views match the schemas', () => {
  it('tasks and workflow', () => {
    expectTypeOf<Defined<Task> extends views.Task ? true : false>().toEqualTypeOf<true>();
    expectTypeOf<
      Defined<TaskWorkflow> extends views.TaskWorkflow ? true : false
    >().toEqualTypeOf<true>();
  });

  it('automations, runs and routines', () => {
    expectTypeOf<
      Defined<Automation> extends views.Automation ? true : false
    >().toEqualTypeOf<true>();
    expectTypeOf<
      Defined<AutomationRun> extends views.AutomationRun ? true : false
    >().toEqualTypeOf<true>();
    expectTypeOf<Defined<Routine> extends views.Routine ? true : false>().toEqualTypeOf<true>();
  });

  it('agent stats', () => {
    expectTypeOf<
      Defined<AgentStats> extends views.AgentStats ? true : false
    >().toEqualTypeOf<true>();
  });
});

describe('task history codes (L17 §5.7)', () => {
  it('reads a code and never a comment that looks like one', () => {
    expect(TaskEventCodeSchema.safeParse('::status:done').success).toBe(true);
    expect(TaskEventCodeSchema.safeParse('status:done').success).toBe(false);
    const [event] = TaskSchema.parse(fixtures.taskFixture).events;
    expect(event).toMatchObject({ code: '::comment', text: '::status:done is only text here' });
  });
});

describe('unknown amounts (L21 §5.3)', () => {
  it('are null, and required so that nobody forgets to say so', () => {
    const { billedUsd: _billed, ...withoutCost } = fixtures.automationRunFixture;
    expect(AutomationRunSchema.safeParse(withoutCost).success).toBe(false);
  });
});

describe('automation drafts (L18 §2.1, §3.2)', () => {
  const draft = {
    name: 'A',
    agentId: ids.agent,
    prompt: 'Do it',
    trigger: { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' },
  };
  const accepts = (value: unknown) => AutomationDraftSchema.safeParse(value).success;

  it('keeps the bounds of the columns', () => {
    expect(accepts(draft)).toBe(true);
    expect(accepts({ ...draft, name: 'n'.repeat(81) })).toBe(false);
    expect(accepts({ ...draft, prompt: '  ' })).toBe(false);
    expect(accepts({ ...draft, prompt: 'p'.repeat(20_001) })).toBe(false);
    expect(accepts({ ...draft, maxRunSeconds: 119 })).toBe(false);
    expect(accepts({ ...draft, maxRunsPerHour: 201 })).toBe(false);
    expect(accepts({ ...draft, precheck: { argv: Array(17).fill('x') } })).toBe(false);
    expect(accepts({ ...draft, precheck: { argv: ['a\0b'] } })).toBe(false);
  });

  it('a conversation destination names its conversation, and no other does', () => {
    expect(accepts({ ...draft, destination: { kind: 'conversation' } })).toBe(false);
    const named = { kind: 'inbox', conversationId: ids.conversation };
    expect(accepts({ ...draft, destination: named })).toBe(false);
    expect(accepts({ ...draft, destination: { kind: 'inbox' } })).toBe(true);
  });

  it('a patch may hold one field, or none', () => {
    expect(AutomationPatchSchema.parse({ precheck: null })).toEqual({ precheck: null });
    expect(AutomationPatchSchema.parse({})).toEqual({});
    expect(AutomationPatchSchema.safeParse({ enabled: true }).success).toBe(false);
  });

  it('a cron has five fields and an event has no spaces', () => {
    const cron = (value: string) =>
      TriggerInputSchema.safeParse({ kind: 'schedule', cron: value, tz: 'UTC' }).success;
    expect(cron('*/5 * * * *')).toBe(true);
    expect(cron('* * * *')).toBe(false);
    expect(cron('* * * * * *')).toBe(false);
    const event = { kind: 'event', source: 'github', event: 'issues opened' };
    expect(TriggerInputSchema.safeParse(event).success).toBe(false);
  });
});

describe('search and inbox additions (L25 §3.1, §5.2.1)', () => {
  const hit = (kind: string, entityId: string) => ({
    id: `${kind}:${entityId}`,
    kind,
    entityId,
    title: 'Fix the login',
    ranges: [],
    href: '/tasks',
    score: 1,
  });

  it('finds tasks and automations, each with its own id', () => {
    expect(SearchHitSchema.safeParse(hit('task', ids.task)).success).toBe(true);
    expect(SearchHitSchema.safeParse(hit('automation', ids.automation)).success).toBe(true);
    expect(SearchHitSchema.safeParse(hit('task', ids.automation)).success).toBe(false);
    expect(SearchHitSchema.safeParse(hit('automation', ids.routine)).success).toBe(false);
  });

  it('a decision offers at most five answers, and none to who may not answer it', () => {
    const parse = (options: unknown[]) =>
      InboxDecisionSchema.safeParse({ approvalId: ids.approval, options }).success;
    expect(parse(['allow-once', 'deny'])).toBe(true);
    expect(parse([])).toBe(true);
    expect(parse(Array(6).fill('deny'))).toBe(false);
  });
});
