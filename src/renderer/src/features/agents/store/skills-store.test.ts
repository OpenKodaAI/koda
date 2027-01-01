import { beforeEach, describe, expect, it } from 'vitest';
import { useSkillsStore } from './skills-store';

describe('skills store', () => {
  beforeEach(() => useSkillsStore.setState({ editor: null, editorKey: 0 }));
  it('keeps editor selection only and never shadows the Core library', () => {
    expect(useSkillsStore.getState()).not.toHaveProperty('skills');
  });
  it('opens the editor with a fresh key every time', () => {
    const { openNew, openSkill, closeEditor } = useSkillsStore.getState();
    openNew({ scope: 'agent', agentId: 'rune' });
    expect(useSkillsStore.getState().editor).toEqual({
      kind: 'new',
      placement: { scope: 'agent', agentId: 'rune' },
    });
    const first = useSkillsStore.getState().editorKey;
    openSkill('b');
    expect(useSkillsStore.getState().editorKey).toBe(first + 1);
    closeEditor();
    expect(useSkillsStore.getState().editor).toBeNull();
  });
});
