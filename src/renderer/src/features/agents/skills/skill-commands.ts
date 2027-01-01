import type { Skill, SkillFile } from '@/domain';
import { getDataLayer, coreEntityId, runCommand, uploadBytes } from '@/services';
import type { SkillForm, SkillPlacement } from '../lib/skills';

export function placementOf({ scope, agentId }: SkillPlacement) {
  if (scope === 'global') return { scope };
  if (!agentId) throw new Error('Missing agent');
  return { scope, agentId: coreEntityId('agt', agentId) };
}

// The browser file belongs only to this draft. Removed files and discarded edits never upload.
const pending = new WeakMap<SkillFile, File>();
export function stagedFile(file: File): SkillFile {
  const item = { name: file.name, sizeBytes: file.size };
  pending.set(item, file);
  return item;
}

export async function saveSkill(input: SkillForm, initial?: Skill) {
  const { agentId: _, ...rest } = input;
  const form = { ...rest, ...placementOf(input) };
  const files = [];
  for (const item of input.files) {
    const file = pending.get(item);
    if (file)
      files.push(
        await uploadBytes(getDataLayer(), {
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        }),
      );
  }
  if (!initial) return runCommand('skills.create', { form, files });
  if (!initial.version) throw new Error('Missing version');
  return runCommand('skills.update', { form, files, id: initial.id, baseVersion: initial.version });
}
