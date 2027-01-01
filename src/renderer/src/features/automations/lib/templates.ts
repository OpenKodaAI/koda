import type { TFunction } from 'i18next';
import { blankDraft, literalVariables, type AutomationDraft } from './draft';
import { localTimezone, parseCron } from './schedule';

export type TemplateId = 'digest' | 'triage' | 'report' | 'ci' | 'deps' | 'blank';

export const templateIds: TemplateId[] = ['digest', 'triage', 'report', 'ci', 'deps', 'blank'];

const schedules: Partial<Record<TemplateId, string>> = { report: '0 8 * * 1', deps: '0 6 * * 3' };
const events: Partial<Record<TemplateId, Partial<AutomationDraft['event']>>> = {
  triage: { event: 'issues.opened' },
  ci: { event: 'workflow_run.failed', filter: 'branch:main' },
};

/** A starting draft per template; names and prompts come from the locale. */
export function templateDraft(id: TemplateId, t: TFunction, agentId: string): AutomationDraft {
  const base = blankDraft(agentId);
  if (id === 'blank') return base;
  const text = (key: string) => t(`automations:templates.${id}.${key}`, literalVariables);
  const event = events[id];
  const cron = schedules[id];
  return {
    ...base,
    name: text('name'),
    description: text('description'),
    prompt: text('prompt'),
    ...(event ? { triggerKind: 'event', event: { ...base.event, ...event } } : {}),
    ...(cron ? { schedule: { ...base.schedule, ...parseCron(cron, localTimezone()) } } : {}),
  };
}
