import type { KnowledgeItem, MascotSpec, ReasoningEffort } from '@/domain';
import { mascotAccessories, mascotHues, mascotShapes } from '@/design-system/mascots';
import { legacyEntityId, type CoreAgentDraft } from '@/services';
import { creationSteps, type CreationForm, type CreationStep } from './creation';
import { knowledgeSources } from './knowledge';

type DraftForm = CoreAgentDraft['form'];

const EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'max'];

const oneOf = <T extends string>(list: readonly T[], value: string): value is T =>
  (list as readonly string[]).includes(value);

/** The draft's mascot when every part is one the screens can draw, else `fallback`. */
function mascotOf(draft: DraftForm['mascot'], fallback: MascotSpec): MascotSpec {
  const { seed, shape, hue, accessory } = draft;
  return oneOf(mascotShapes, shape) && oneOf(mascotHues, hue) && oneOf(mascotAccessories, accessory)
    ? { seed, shape, hue, accessory }
    : fallback;
}

function knowledgeOf(items: DraftForm['knowledge'], now: string): KnowledgeItem[] {
  return items.map((item, index) => {
    const { source } = item;
    return {
      id: `draft-kn-${index}`,
      kind: item.kind,
      name: item.name,
      location: item.location,
      ...(item.sizeBytes === undefined ? {} : { sizeBytes: item.sizeBytes }),
      // Nothing is indexed before the agent exists.
      status: 'indexing',
      addedAt: now,
      ...(source && oneOf(knowledgeSources, source.brand)
        ? { source: { brand: source.brand, itemCount: source.itemCount, sync: source.sync } }
        : {}),
    };
  });
}

/**
 * A saved creation draft (`agents.draft`, L10 §4.2) back in the creation page's shape: the
 * inverse of `toCoreForm`. A draft saves whatever the user typed, so a value the screens cannot
 * show (an unknown mascot part or effort) falls back to `fallback`'s.
 */
export function formFromDraft(draft: DraftForm, fallback: CreationForm, now: string): CreationForm {
  return {
    templateId: draft.templateId,
    name: draft.name,
    role: draft.role,
    description: draft.description,
    mascot: mascotOf(draft.mascot, fallback.mascot),
    providerId: draft.providerId ? legacyEntityId(draft.providerId) : '',
    modelId: draft.modelId,
    effort: oneOf(EFFORTS, draft.effort) ? draft.effort : fallback.effort,
    instructions: draft.instructions,
    tools: draft.tools.map((tool) => ({ ...tool })),
    skills: draft.skills.map((skill) => ({
      ...skill,
      files: skill.files.map((file) => ({ ...file })),
      tools: [...skill.tools],
    })),
    disabledSkills: [...draft.disabledSkills],
    knowledge: knowledgeOf(draft.knowledge, now),
  };
}

/** The steps a resumed draft has been through: every step up to the saved one. */
export function visitedUpTo(step: CreationStep): Set<CreationStep> {
  return new Set(creationSteps.slice(0, creationSteps.indexOf(step) + 1));
}
