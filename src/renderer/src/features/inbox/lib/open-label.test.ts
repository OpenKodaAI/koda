import { describe, expect, it } from 'vitest';
import { openLabelKey } from './open-label';

describe('openLabelKey', () => {
  it('names the destination', () => {
    expect(openLabelKey('/chat/launch')).toBe('open.conversation');
    expect(openLabelKey('/tasks/task-1')).toBe('open.task');
    expect(openLabelKey('/code/acme-web/pulls/412')).toBe('open.pullRequest');
    expect(openLabelKey('/code/acme-web/pipelines/pipe-1')).toBe('open.pipeline');
    expect(openLabelKey('/automations/auto-1')).toBe('open.automation');
    expect(openLabelKey('/reports')).toBe('open.reports');
    expect(openLabelKey('/settings/tasks')).toBe('open.settings');
    expect(openLabelKey('/integrations?integration=x&account=y')).toBe('open.integrations');
    expect(openLabelKey('/agents/nova?dialog=audience')).toBe('open.review');
    expect(openLabelKey('/settings/safety?show=integrity')).toBe('open.review');
    expect(openLabelKey('/agents/nova')).toBe('open.agent');
    expect(openLabelKey('/agents/skills?skill=skl_1')).toBe('open.skill');
    expect(openLabelKey('/inbox')).toBe('open.item');
  });
});
