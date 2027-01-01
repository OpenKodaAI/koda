import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MascotReactionKind } from '@/design-system/mascots';
import { emptyForm, type CreationForm } from './creation';
import { fileItem, linkItem } from './knowledge';
import {
  createReactionQueue,
  diffReactions,
  pickReaction,
  reactionFor,
  typingStep,
} from './reactions';

const base = (): CreationForm =>
  emptyForm({ seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' });

const withTool = (form: CreationForm, id: string, access: 'off' | 'read' | 'write') => ({
  ...form,
  tools: form.tools.map((tool) => (tool.integrationId === id ? { ...tool, access } : tool)),
});

describe('diffReactions', () => {
  it('finds nothing when nothing changed', () => {
    const form = base();
    expect(diffReactions(form, form)).toEqual([]);
    expect(diffReactions(form, { ...form, description: 'Reviews pull requests' })).toEqual([]);
  });

  it('model or provider changed → model (nod)', () => {
    const form = base();
    expect(diffReactions(form, { ...form, modelId: 'claude-opus-5-5' })).toEqual([
      { kind: 'model' },
    ]);
    expect(diffReactions(form, { ...form, providerId: 'openai', modelId: 'gpt-6' })).toEqual([
      { kind: 'model' },
    ]);
    expect(reactionFor.model).toBe('nod');
  });

  it('an integration switched on → toolOn (happy); switched off → toolOff (no gesture)', () => {
    const form = base();
    const on = withTool(form, 'slack', 'write');
    expect(diffReactions(form, on)).toEqual([{ kind: 'toolOn', integrationId: 'slack' }]);
    expect(pickReaction(diffReactions(form, on))).toBe('happy');
    // read → write is not a new connection.
    expect(diffReactions(on, withTool(on, 'slack', 'read'))).toEqual([]);
    const off = withTool(on, 'slack', 'off');
    expect(diffReactions(on, off)).toEqual([{ kind: 'toolOff', integrationId: 'slack' }]);
    expect(pickReaction(diffReactions(on, off))).toBeNull();
  });

  it('name or role edited → identity (drives the greeting, no gesture)', () => {
    const form = base();
    expect(diffReactions(form, { ...form, name: 'I' })).toEqual([{ kind: 'identity' }]);
    expect(diffReactions(form, { ...form, role: 'Reviewer' })).toEqual([{ kind: 'identity' }]);
    expect(pickReaction([{ kind: 'identity' }])).toBeNull();
  });

  it('colour, shape or accessory changed → look (curious)', () => {
    const form = base();
    for (const mascot of [
      { ...form.mascot, hue: 'sky' as const },
      { ...form.mascot, shape: 'drop' as const },
      { ...form.mascot, accessory: 'glasses' as const },
    ]) {
      expect(diffReactions(form, { ...form, mascot })).toEqual([{ kind: 'look' }]);
    }
    expect(pickReaction([{ kind: 'look' }])).toBe('curious');
  });

  it('skill or knowledge added → skill / knowledge (counter only)', () => {
    const form = base();
    const skill = {
      name: 'triage',
      title: 'Triage',
      description: '',
      instructions: '',
      files: [],
      tools: [],
    };
    expect(diffReactions(form, { ...form, skills: [skill] })).toEqual([{ kind: 'skill' }]);
    const disabled = { ...form, disabledSkills: ['web-research'] };
    expect(diffReactions(disabled, form)).toEqual([{ kind: 'skill' }]);
    expect(diffReactions(form, disabled)).toEqual([]);
    const now = '2026-01-01T00:00:00Z';
    expect(
      diffReactions(form, { ...form, knowledge: [linkItem('https://acme.dev', now)] }),
    ).toEqual([{ kind: 'knowledge' }]);
    expect(
      diffReactions(form, { ...form, knowledge: [fileItem({ name: 'a.pdf', size: 1 }, now)] }),
    ).toEqual([{ kind: 'knowledge' }]);
    expect(pickReaction([{ kind: 'skill' }, { kind: 'knowledge' }])).toBeNull();
  });

  it('collapses a bulk replace (a template) into one quiet event', () => {
    const form = base();
    const applied: CreationForm = {
      ...form,
      name: 'Iris',
      role: 'Reviewer',
      mascot: { ...form.mascot, hue: 'orchid', shape: 'cloud' },
      knowledge: [linkItem('https://acme.dev', '2026-01-01T00:00:00Z')],
    };
    expect(diffReactions(form, applied)).toEqual([{ kind: 'replaced' }]);
    expect(pickReaction(diffReactions(form, applied))).toBeNull();
  });

  it('page signals map to happy and oops', () => {
    expect(reactionFor.applied).toBe('happy');
    expect(reactionFor.invalid).toBe('oops');
  });

  it('puts a gesture first when a diff has several events', () => {
    const form = base();
    const next = { ...withTool(form, 'slack', 'read'), name: 'Iris' };
    expect(pickReaction(diffReactions(form, next))).toBe('happy');
  });
});

describe('createReactionQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const played: MascotReactionKind[] = [];
    const queue = createReactionQueue({ gap: 900, onPlay: (kind) => played.push(kind) });
    return { played, queue };
  };

  it('plays the first gesture at once', () => {
    const { played, queue } = setup();
    queue.push('nod');
    expect(played).toEqual(['nod']);
  });

  it('coalesces a burst: one now, then only the latest after the gap', () => {
    const { played, queue } = setup();
    queue.push('curious');
    vi.advanceTimersByTime(100);
    queue.push('nod');
    vi.advanceTimersByTime(100);
    queue.push('happy');
    queue.push('curious');
    expect(played).toEqual(['curious']);
    vi.advanceTimersByTime(699);
    expect(played).toEqual(['curious']);
    vi.advanceTimersByTime(1);
    expect(played).toEqual(['curious', 'curious']);
    vi.advanceTimersByTime(5000);
    expect(played).toEqual(['curious', 'curious']);
  });

  it('keeps the minimum gap after a delayed gesture too', () => {
    const { played, queue } = setup();
    queue.push('nod');
    queue.push('happy');
    vi.advanceTimersByTime(900);
    expect(played).toEqual(['nod', 'happy']);
    queue.push('oops');
    expect(played).toEqual(['nod', 'happy']);
    vi.advanceTimersByTime(900);
    expect(played).toEqual(['nod', 'happy', 'oops']);
  });

  it('plays immediately once the gap has passed', () => {
    const { played, queue } = setup();
    queue.push('nod');
    vi.advanceTimersByTime(2000);
    queue.push('happy');
    expect(played).toEqual(['nod', 'happy']);
  });

  it('dispose drops what is waiting', () => {
    const { played, queue } = setup();
    queue.push('nod');
    queue.push('happy');
    queue.dispose();
    vi.advanceTimersByTime(2000);
    expect(played).toEqual(['nod']);
  });
});

describe('typingStep', () => {
  it('reveals one character per tick for short texts and more for long ones', () => {
    expect(typingStep(10, 28)).toBe(1);
    expect(typingStep(56, 28)).toBe(2);
    expect(typingStep(0, 28)).toBe(1);
  });
});
