import type { Agent } from '@/domain';

/** The sections of the editor, in the questions that they answer about the agent. */
export const editorNavGroups = [
  { id: 'agent', sections: ['overview', 'identity'] },
  { id: 'mind', sections: ['instructions', 'model', 'memory', 'knowledge'] },
  { id: 'work', sections: ['tools', 'skills', 'routines', 'artifacts'] },
  { id: 'control', sections: ['permissions', 'limits', 'storage', 'danger'] },
] as const;

export const editorSections = editorNavGroups.flatMap((group) => [...group.sections]);

export type EditorSection = (typeof editorSections)[number];

export function isEditorSection(value: string | null): value is EditorSection {
  return value !== null && (editorSections as readonly string[]).includes(value);
}

export function editorLocation(params: URLSearchParams): {
  section: EditorSection;
  audience: boolean;
} {
  const audience = params.get('dialog') === 'audience';
  const raw = params.get('section');
  const section = isEditorSection(raw) ? raw : 'overview';
  return { section: audience ? 'permissions' : section, audience };
}

/** Which agent fields each section edits — used to mark sections with unsaved changes. */
export const sectionFields: Partial<Record<EditorSection, (keyof Agent)[]>> = {
  identity: ['name', 'role', 'description', 'mascot'],
  instructions: ['instructions'],
  model: ['providerId', 'modelId', 'effort'],
  memory: ['memory', 'memoryEnabled'],
  knowledge: ['knowledge'],
  tools: ['tools'],
  skills: ['disabledSkills'],
  artifacts: ['artifacts'],
  storage: ['storage'],
  permissions: ['permissions'],
};
