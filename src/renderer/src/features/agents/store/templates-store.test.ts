import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentTemplate } from '@/domain';
import { readQuery, type FormLike } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import {
  deleteTemplate,
  renameTemplate,
  restoreTemplate,
  saveTemplate,
  TEMPLATES_INPUT,
  uniqueTemplateName,
} from './templates-store';

const named = (id: string, name: string, savedAt: string): AgentTemplate => ({
  id,
  name,
  role: 'Reviewer',
  description: 'Reviews pull requests.',
  mascot: { seed: 'm', shape: 'cloud', hue: 'iris', accessory: 'none' },
  skills: [],
  savedAt,
});

const form = (name: string): FormLike => ({
  templateId: null,
  name,
  role: 'Reviewer',
  description: 'Reviews pull requests.',
  mascot: { seed: 'm', shape: 'cloud', hue: 'iris', accessory: 'none' },
  providerId: '',
  modelId: '',
  effort: 'medium',
  instructions: 'Review carefully.',
  tools: [],
  skills: [],
  disabledSkills: [],
  knowledge: [],
});

let harness: Harness;

beforeEach(() => {
  harness = createHarness({ target: 'web', params: 'live=off&seed=empty' });
  setDataLayerForTests(harness.layer);
});

afterEach(() => setDataLayerForTests(undefined));

const names = async () =>
  (await readQuery('agents.templates', TEMPLATES_INPUT)).map((item) => item.name);

describe('templates (L30 §5.9 row 10)', () => {
  it('saves through agents.saveTemplate; the Core numbers a taken name', async () => {
    const first = await saveTemplate({ form: form('Reviewer') }, 'Reviewer');
    const second = await saveTemplate({ form: form('Reviewer') }, ' reviewer ');
    expect(first.id).toMatch(/^tpl_/);
    expect(second.name).toBe('reviewer 2');
    expect(harness.callsTo('agents.saveTemplate')).toHaveLength(2);
    expect(await names()).toEqual(['reviewer 2', 'Reviewer']);
  });

  it('renames (ignoring blanks) and refuses a taken name', async () => {
    const alpha = await saveTemplate({ form: form('Alpha') }, 'Alpha');
    await saveTemplate({ form: form('Beta') }, 'Beta');
    await renameTemplate(alpha.id, '   ');
    expect(harness.callsTo('agents.renameTemplate')).toHaveLength(0);
    await expect(renameTemplate(alpha.id, 'beta')).rejects.toMatchObject({
      code: 'template.name_taken',
    });
    await renameTemplate(alpha.id, 'Gamma');
    expect(await names()).toContain('Gamma');
  });

  it('deletes softly and restores (undo)', async () => {
    const alpha = await saveTemplate({ form: form('Alpha') }, 'Alpha');
    await deleteTemplate(alpha.id);
    expect(await names()).toEqual([]);
    await restoreTemplate(alpha.id);
    expect(await names()).toEqual(['Alpha']);
  });
});

describe('uniqueTemplateName', () => {
  it('trims, caps the length and skips the template being renamed', () => {
    const list = [named('a', 'Docs', '2026-12-01T00:00:00.000Z')];
    expect(uniqueTemplateName('  Docs ', list)).toBe('Docs 2');
    expect(uniqueTemplateName('Docs', list, 'a')).toBe('Docs');
    expect(uniqueTemplateName('x'.repeat(80), [])).toHaveLength(48);
  });
});
