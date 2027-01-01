import type { Agent } from '@/domain';

/**
 * The pages of an agent, each a question about it, and the sections under each other on them. A
 * link names a section (`?section=`), so links keep working when a section moves.
 */
export const editorPages = [
  { id: 'overview', sections: ['overview'] },
  { id: 'profile', sections: ['identity', 'instructions'] },
  { id: 'brain', sections: ['model', 'limits'] },
  { id: 'knowledge', sections: ['knowledge', 'memory'] },
  { id: 'abilities', sections: ['tools', 'skills'] },
  { id: 'routines', sections: ['routines'] },
  { id: 'files', sections: ['artifacts', 'storage'] },
  { id: 'permissions', sections: ['permissions'] },
] as const;

export type EditorPage = (typeof editorPages)[number];
export type EditorPageId = EditorPage['id'];
export type EditorSection = EditorPage['sections'][number];

const editorSections: readonly EditorSection[] = editorPages.flatMap((page) => [...page.sections]);

export function isEditorSection(value: string | null): value is EditorSection {
  return value !== null && (editorSections as readonly string[]).includes(value);
}

/** The page that a section lies on. */
export function pageOf(section: EditorSection): EditorPage {
  return (
    editorPages.find((page) => (page.sections as readonly EditorSection[]).includes(section)) ??
    editorPages[0]
  );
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

/** Which agent fields each section edits — used to mark pages with unsaved changes. */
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
