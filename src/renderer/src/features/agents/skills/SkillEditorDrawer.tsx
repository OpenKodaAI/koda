import { useEffect, useRef, useState } from 'react';
import type { AgentView } from '@/services';
import { useSkillsStore, type SkillEditorTarget } from '../store/skills-store';
import { SkillEditorPanel } from './SkillEditorPanel';

export interface SkillEditorDrawerProps {
  agents: AgentView[];
}

/**
 * Mount once per page. Shows the skill the store points at (`openNew` / `openSkill`) and keeps
 * the last one mounted while the drawer slides out.
 */
export function SkillEditorDrawer({ agents }: SkillEditorDrawerProps) {
  const editor = useSkillsStore((state) => state.editor);
  const editorKey = useSkillsStore((state) => state.editorKey);
  const [shown, setShown] = useState<{ target: SkillEditorTarget; key: number } | null>(null);
  if (editor && shown?.key !== editorKey) setShown({ target: editor, key: editorKey });

  // Leaving the page closes the editor it showed, but not one a command just opened elsewhere.
  const shownKey = useRef<number | null>(null);
  useEffect(() => {
    shownKey.current = shown?.key ?? null;
  });
  useEffect(
    () => () => {
      const store = useSkillsStore.getState();
      if (store.editor && store.editorKey === shownKey.current) store.closeEditor();
    },
    [],
  );
  if (!shown) return null;
  return (
    <SkillEditorPanel
      key={shown.key}
      target={shown.target}
      open={editor !== null && shown.key === editorKey}
      agents={agents}
    />
  );
}
