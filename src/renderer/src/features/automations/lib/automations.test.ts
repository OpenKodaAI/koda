import i18next from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CoreAutomation, CoreAutomationRun } from '@/services';
import { createDates } from '@/shared/lib/dates';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { joinArgs, splitArgs } from './args';
import {
  blankDraft,
  draftFromAutomation,
  draftProblem,
  sameDraft,
  toCreate,
  toPatch,
} from './draft';
import { describeSchedule, parseCron, scheduleChip, toCron, type ScheduleSpec } from './schedule';
import {
  average,
  compactUntil,
  formatNextRun,
  lastWeek,
  recentRuns,
  runTotal,
  successRate,
} from './stats';
import { templateDraft } from './templates';

const i18n = i18next.createInstance();
const EN = createDates({ locale: 'en' });
const PT = createDates({ locale: 'pt-BR' });

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { automations: en }, 'pt-BR': { automations: ptBR } },
    interpolation: { escapeValue: false },
  });
});

const tEn = () => i18n.getFixedT('en');
const tPt = () => i18n.getFixedT('pt-BR');

const spec = (patch: Partial<ScheduleSpec>): ScheduleSpec => ({
  preset: 'weekdays',
  hour: 9,
  minute: 0,
  days: [1, 2, 3, 4, 5],
  timezone: 'America/Sao_Paulo',
  cron: '',
  ...patch,
});

describe('schedule sentence', () => {
  it('describes each preset in English', () => {
    const t = tEn();
    expect(describeSchedule(spec({}), t, EN)).toBe('Runs on weekdays at 9:00 AM (São Paulo)');
    expect(describeSchedule(spec({ preset: 'daily', hour: 7 }), t, EN)).toBe(
      'Runs every day at 7:00 AM (São Paulo)',
    );
    expect(describeSchedule(spec({ preset: 'hourly', minute: 5 }), t, EN)).toBe(
      'Runs every hour at :05',
    );
    expect(
      describeSchedule(
        spec({ preset: 'weekly', days: [1], hour: 14, minute: 30, timezone: 'Europe/Lisbon' }),
        t,
        EN,
      ),
    ).toBe('Runs every Monday at 2:30 PM (Lisbon)');
    expect(describeSchedule(spec({ preset: 'custom', days: [5, 1, 3] }), t, EN)).toBe(
      'Runs on Mon, Wed, and Fri at 9:00 AM (São Paulo)',
    );
    expect(describeSchedule(spec({ preset: 'custom', days: [] }), t, EN)).toBe(
      'Pick at least one day',
    );
  });

  it('localizes time format, weekdays and wording', () => {
    const t = tPt();
    expect(describeSchedule(spec({}), t, PT)).toBe('Executa em dias úteis às 09:00 (São Paulo)');
    expect(describeSchedule(spec({ preset: 'weekly', days: [3], hour: 6 }), t, PT)).toBe(
      'Executa toda quarta-feira às 06:00 (São Paulo)',
    );
  });

  it('builds short chips', () => {
    expect(scheduleChip(spec({}), tEn(), EN)).toBe('Weekdays 9:00 AM');
    expect(scheduleChip(spec({ preset: 'weekly', days: [1], hour: 8 }), tEn(), EN)).toBe(
      'Mon 8:00 AM',
    );
    expect(scheduleChip(spec({ preset: 'daily', hour: 7 }), tPt(), PT)).toBe('Diário 07:00');
  });
});

describe('cron', () => {
  it('round-trips every preset', () => {
    for (const cron of ['15 * * * *', '0 7 * * *', '0 9 * * 1-5', '0 8 * * 1', '30 18 * * 1,3,5']) {
      expect(toCron(parseCron(cron, 'UTC'))).toBe(cron);
    }
  });

  it('keeps an expression that no preset has', () => {
    const read = parseCron('*/5 * 1 * *', 'Asia/Tokyo');
    expect(read).toMatchObject({ preset: 'cron', cron: '*/5 * 1 * *', timezone: 'Asia/Tokyo' });
    expect(toCron(read)).toBe('*/5 * 1 * *');
    expect(describeSchedule(read, tEn(), EN)).toBe('Runs on the schedule */5 * 1 * * (Tokyo)');
  });
});

const NOW = Date.parse('2026-12-10T12:00:00Z');

it('says how far the next run is', () => {
  expect(compactUntil('2026-12-10T12:25:00Z', NOW)).toBe('25m');
  expect(compactUntil('2026-12-11T07:00:00Z', NOW)).toBe('19h');
  expect(compactUntil('2026-12-14T12:00:00Z', NOW)).toBe('4d');
  expect(compactUntil('2026-12-10T11:00:00Z', NOW)).toBeNull();
  expect(formatNextRun('2026-12-11T07:00:00Z', tEn(), NOW)).toBe('in 19h');
  expect(formatNextRun('2026-12-11T07:00:00Z', tPt(), NOW)).toBe('em 19h');
  expect(formatNextRun('2026-12-10T11:00:00Z', tEn(), NOW)).toBe('now');
});

const run = (
  status: CoreAutomationRun['status'],
  hoursAgo = 1,
  billedUsd: number | null = 0.01,
): CoreAutomationRun => ({
  id: `arn_${status}${hoursAgo}`,
  automationId: 'aut_1',
  cause: 'schedule',
  status,
  startedAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
  endedAt: null,
  durationSeconds: 30,
  summary: 'ok',
  tokens: 1000,
  billedUsd,
  equivalentUsd: null,
  origin: 'local',
});

describe('figures of the listed runs', () => {
  it('count only the runs that finished', () => {
    const runs = [run('success'), run('failed'), run('skipped'), run('running'), run('queued')];
    expect(successRate(runs)).toBe(0.5);
    expect(successRate([run('skipped')])).toBeUndefined();
    expect(average(runs, (one) => one.durationSeconds)).toBe(30);
  });

  it('keep an unknown cost unknown', () => {
    expect(runTotal([run('success', 1, null)], (one) => one.billedUsd)).toEqual({
      value: null,
      partial: true,
    });
    expect(runTotal([run('success'), run('failed', 2, null)], (one) => one.billedUsd)).toEqual({
      value: 0.01,
      partial: true,
    });
    expect(runTotal([], (one) => one.billedUsd)).toEqual({ value: 0, partial: false });
  });

  it('know whether the list reaches back a week', () => {
    const old = run('success', 24 * 8);
    expect(lastWeek([run('success'), old], true, NOW)).toEqual({
      runs: [run('success')],
      complete: true,
    });
    expect(lastWeek([run('success')], true, NOW).complete).toBe(false);
    expect(lastWeek([run('success')], false, NOW).complete).toBe(true);
  });

  it('give the sparkline its runs oldest first', () => {
    const runs = [run('success', 1), run('failed', 3), run('success', 2)];
    expect(recentRuns(runs, 2).map((one) => one.startedAt)).toEqual([
      run('success', 2).startedAt,
      run('success', 1).startedAt,
    ]);
  });
});

it('splits a command as typed and joins it again', () => {
  expect(splitArgs(` git -C "/my repo" log '--format=%s "x"' `)).toEqual([
    'git',
    '-C',
    '/my repo',
    'log',
    '--format=%s "x"',
  ]);
  expect(splitArgs('')).toEqual([]);
  const argv = ['a b', 'c', 'say "hi"'];
  expect(splitArgs(joinArgs(argv))).toEqual(argv);
});

const row = (over: Partial<CoreAutomation> = {}): CoreAutomation => ({
  id: 'aut_1',
  agentId: 'agt_1',
  name: 'Digest',
  description: '',
  prompt: 'Sum up.',
  trigger: {
    kind: 'schedule',
    label: 'Daily',
    cron: '0 7 * * *',
    tz: 'UTC',
    missed: 'skip',
    catchUpMax: 5,
    overlap: 'queue',
  },
  destination: { kind: 'inbox', label: '' },
  enabled: true,
  maxRunSeconds: 600,
  maxRunsPerHour: 20,
  skipIfUnchanged: false,
  runsOnHost: false,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  author: 'user',
  runs: [],
  ...over,
});

describe('what the form sends', () => {
  it('sends only what changed, so a device can rename an automation with a check', () => {
    const saved = draftFromAutomation(row({ precheck: { argv: ['npm', 'test'] } }));
    expect(saved.precheck).toBe('npm test');
    expect(sameDraft(saved, { ...saved })).toBe(true);
    expect(toPatch(saved, { ...saved, name: 'New' }, 'Daily')).toEqual({ name: 'New' });
    expect(toPatch(saved, { ...saved, precheck: '' }, 'Daily')).toEqual({ precheck: null });
  });

  it('keeps the missed-run rules of the schedule', () => {
    const saved = draftFromAutomation(row());
    const next = { ...saved, schedule: { ...saved.schedule, hour: 8 } };
    expect(toPatch(saved, next, 'Daily 8')).toEqual({
      trigger: {
        kind: 'schedule',
        label: 'Daily 8',
        cron: '0 8 * * *',
        tz: 'UTC',
        missed: 'skip',
        catchUpMax: 5,
        overlap: 'queue',
      },
    });
  });

  it('leaves out what needs this computer unless it is on', () => {
    const draft = {
      ...blankDraft('agt_1'),
      name: 'Hook',
      prompt: 'Go',
      triggerKind: 'webhook' as const,
    };
    const sent = toCreate(draft, 'Webhook');
    expect(sent.trigger).toEqual({
      kind: 'webhook',
      label: 'Webhook',
      scheme: 'koda',
      overlap: 'queue',
    });
    expect(sent).not.toHaveProperty('precheck');
    const risky = { ...draft, webhook: { ...draft.webhook, payloadIsRequest: true } };
    expect(toCreate(risky, 'Webhook').trigger).toMatchObject({ payloadIsRequest: true });
  });

  it('names what is missing', () => {
    const draft = { ...blankDraft('agt_1'), name: 'A', prompt: 'B' };
    expect(draftProblem(draft)).toBeNull();
    expect(draftProblem({ ...draft, name: ' ' })).toBe('form.problem.name');
    expect(draftProblem({ ...draft, agentId: '' })).toBe('form.problem.agent');
    expect(draftProblem({ ...draft, prompt: '' })).toBe('form.problem.prompt');
    expect(draftProblem({ ...draft, skipIfUnchanged: true })).toBe('form.problem.precheck');
    const where = { kind: 'conversation' as const, conversationId: '', label: '' };
    expect(draftProblem({ ...draft, destination: where })).toBe('form.problem.conversation');
  });
});

describe('templates', () => {
  it('fill the form in the language of the app and keep the prompt variables', () => {
    const triage = templateDraft('triage', tPt(), 'agt_1');
    expect(triage).toMatchObject({
      agentId: 'agt_1',
      triggerKind: 'event',
      name: 'Triagem de issues',
    });
    expect(triage.prompt).toContain('{{event.title}}');
    expect(templateDraft('report', tEn(), '').schedule).toMatchObject({
      preset: 'weekly',
      days: [1],
    });
  });
});
