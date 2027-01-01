import type { AgentTemplate } from '@/domain';
import {
  runCommand,
  toCoreForm,
  toTemplateView,
  type CoreAgent,
  type CoreTemplate,
  type FormLike,
} from '@/services';

/** Longest template name (L10 §2). */
export const TEMPLATE_NAME_MAX = 48;

/** The `agents.templates` input every reader shares (one cache entry). */
export const TEMPLATES_INPUT = {} as const;

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** `name`, or `name 2`, `name 3`… — the first one no other template uses (case-insensitive). */
export function uniqueTemplateName(
  name: string,
  templates: AgentTemplate[],
  ignoreId?: string,
): string {
  const root = name.trim().slice(0, TEMPLATE_NAME_MAX).trim();
  const taken = (candidate: string) =>
    templates.some((item) => item.id !== ignoreId && sameName(item.name, candidate));
  let candidate = root;
  for (let n = 2; taken(candidate); n++) candidate = `${root} ${n}`;
  return candidate;
}

type TemplateId = CoreTemplate['id'];

/** Applies `update` to the cached `agents.templates` list while the command runs. */
const patchList = (update: (rows: CoreTemplate[]) => CoreTemplate[]) => () => [
  {
    path: 'agents.templates' as const,
    input: TEMPLATES_INPUT,
    update: (previous: unknown) => update(previous as CoreTemplate[]),
  },
];

/**
 * Saves a template (`agents.saveTemplate`, L10 §5.8, L30 §5.9 row 10): from a saved agent, or
 * from a form (what is on screen, unsaved edits included). The Core numbers a taken name.
 */
export async function saveTemplate(
  source: { agentId: string } | { form: FormLike },
  name: string,
): Promise<AgentTemplate> {
  const row = await runCommand('agents.saveTemplate', {
    source:
      'form' in source
        ? { form: toCoreForm(source.form) }
        : { agentId: source.agentId as CoreAgent['id'] },
    name: name.trim().slice(0, TEMPLATE_NAME_MAX),
  });
  return toTemplateView(row);
}

/** Renames a template; empty names are ignored (`template.name_taken` rejects a taken one). */
export async function renameTemplate(id: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await runCommand(
    'agents.renameTemplate',
    { id: id as TemplateId, name: trimmed },
    {
      optimistic: patchList((rows) =>
        rows.map((row) => (row.id === id ? { ...row, name: trimmed } : row)),
      ),
    },
  );
}

/** Soft-deletes a template; `restoreTemplate` brings it back within 24 h (undo). */
export async function deleteTemplate(id: string): Promise<void> {
  await runCommand(
    'agents.deleteTemplate',
    { id: id as TemplateId },
    { optimistic: patchList((rows) => rows.filter((row) => row.id !== id)) },
  );
}

export async function restoreTemplate(id: string): Promise<void> {
  await runCommand('agents.restoreTemplate', { id: id as TemplateId });
}
