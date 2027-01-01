import { describe, expect, it } from 'vitest';
import { blankDraft, type AutomationDraft } from './draft';
import { prepareSave, rebaseDraft } from './rebase';

const from: AutomationDraft = { ...blankDraft('agt_1'), name: 'Digest', prompt: 'Tell me' };
const schedule = (over: Partial<AutomationDraft['schedule']>): AutomationDraft => ({
  ...from,
  schedule: { ...from.schedule, ...over },
});
const event = (over: Partial<AutomationDraft['event']>, base = from): AutomationDraft => ({
  ...base,
  triggerKind: 'event',
  event: { ...base.event, ...over },
});
const patchOf = (draft: AutomationDraft, newest: AutomationDraft, base = from) =>
  prepareSave(base, draft, newest, () => 'label').patch;

describe('a draft over a newer row', () => {
  it('keeps what this person changed and takes the rest', () => {
    const merged = rebaseDraft(
      from,
      { ...from, description: 'typed' },
      { ...from, name: 'Renamed', description: 'theirs', maxMinutes: 30 },
    );
    expect(merged).toMatchObject({ name: 'Renamed', description: 'typed', maxMinutes: 30 });
  });

  it('takes a text that went back to what it was as not changed', () => {
    expect(rebaseDraft(from, { ...from }, { ...from, prompt: 'New' }).prompt).toBe('New');
  });

  it('keeps the time of a schedule in one piece', () => {
    const merged = rebaseDraft(
      from,
      schedule({ hour: 7 }),
      schedule({ preset: 'weekly', days: [3], hour: 18, timezone: 'UTC' }),
    ).schedule;
    expect(merged).toMatchObject({ preset: 'weekdays', hour: 7, days: from.schedule.days });
    expect(merged.timezone).toBe('UTC');
  });

  it('does not put the event of one service on the account of another', () => {
    const base = event({});
    const mine = event({ event: 'issues.closed', filter: 'bug' }, base);
    const theirs = event(
      { source: 'linear', event: 'issue.created', scopeKind: 'team', filter: 'x', overlap: 'skip' },
      base,
    );
    expect(rebaseDraft(base, mine, theirs).event).toMatchObject({
      source: 'github',
      event: 'issues.closed',
      scopeKind: 'repository',
      filter: 'bug',
      overlap: 'skip',
    });
  });
});

describe('L18 §3.2: what a save sends', () => {
  it('lays one field of a trigger over the schedule that another window saved', () => {
    const newest = schedule({ preset: 'daily', hour: 6 });
    expect(patchOf(schedule({ missed: 'skip' }), newest)).toEqual({
      trigger: expect.objectContaining({ cron: '0 6 * * *', missed: 'skip' }),
    });
  });

  it('sends no trigger when this person did not change it', () => {
    const newest = event({});
    expect(patchOf({ ...from, name: 'Mine' }, newest)).toEqual({ name: 'Mine' });
  });

  it('sends nothing over a trigger that became of another kind', () => {
    const saved = prepareSave(from, schedule({ hour: 7 }), event({}), () => 'label');
    expect(saved.patch).toBeUndefined();
    expect(saved.draft).toMatchObject({ triggerKind: 'schedule', schedule: { hour: 7 } });
  });

  it('replaces it once the person has seen that and saves again', () => {
    expect(patchOf(schedule({ hour: 7 }), event({}), event({}))).toEqual({
      trigger: expect.objectContaining({ kind: 'schedule', cron: '0 7 * * 1-5' }),
    });
  });

  it('has nothing to send when the other window saved the same', () => {
    expect(patchOf(schedule({ hour: 7 }), schedule({ hour: 7 }))).toEqual({});
  });
});
