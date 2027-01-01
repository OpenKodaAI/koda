import { record } from '../kernel';
import { AGENT_NAME_MAX, nameKey } from './names';

/**
 * L10 §5.1 form validation, as `validateForm` in `contracts/entities/agent-validation.ts` runs it
 * with no model catalogue and no integration catalogue (the M1 Core passes neither). Kept in step
 * by the contract suite, which compares `agents.validate` on both legs, and by its test, which runs
 * the literal §5.1 table the Core test runs (`test/fixtures/agent-validation-table.ts`).
 */

const ROLE_MAX = 40;
const DESCRIPTION_MAX = 280;
const INSTRUCTIONS_MIN = 20;
const INSTRUCTIONS_MAX = 50_000;

const SHAPES = ['circle', 'square', 'diamond', 'cloud', 'drop', 'capsule', 'star', 'bean'];
const HUES = [
  'coral',
  'tangerine',
  'honey',
  'moss',
  'mint',
  'lagoon',
  'sky',
  'iris',
  'orchid',
  'cocoa',
  'fog',
];
const ACCESSORIES = [
  'none',
  'cap',
  'tophat',
  'beanie',
  'crown',
  'glasses',
  'sunglasses',
  'monocle',
  'earring',
  'cigar',
  'bowtie',
  'scarf',
  'headphones',
  'tuft',
  'moustache',
];

export type MockStepErrors = Record<string, string>;

const text = (form: Record<string, unknown>, key: string): string =>
  typeof form[key] === 'string' ? form[key] : '';

function mascotValid(value: unknown): boolean {
  const mascot = record(value);
  return (
    Object.keys(mascot).length === 4 &&
    typeof mascot.seed === 'string' &&
    /^[a-z0-9-]{1,64}$/.test(mascot.seed) &&
    SHAPES.includes(String(mascot.shape)) &&
    HUES.includes(String(mascot.hue)) &&
    ACCESSORIES.includes(String(mascot.accessory))
  );
}

function identity(form: Record<string, unknown>, taken: string[], out: MockStepErrors): void {
  const name = text(form, 'name').trim();
  if (!name) out.name = 'nameRequired';
  else if (name.length > AGENT_NAME_MAX) out.name = 'nameLong';
  else if (taken.some((other) => nameKey(other) === nameKey(name))) out.name = 'nameTaken';
  const role = text(form, 'role').trim();
  if (!role) out.role = 'roleRequired';
  else if (role.length > ROLE_MAX) out.role = 'roleLong';
  if (text(form, 'description').length > DESCRIPTION_MAX) out.description = 'descriptionLong';
  if (!mascotValid(form.mascot)) out.mascot = 'mascotInvalid';
}

function brain(form: Record<string, unknown>, out: MockStepErrors): void {
  if (!text(form, 'modelId') || !text(form, 'providerId')) out.modelId = 'modelRequired';
  const length = text(form, 'instructions').trim().length;
  if (length < INSTRUCTIONS_MIN) out.instructions = 'instructionsShort';
  else if (length > INSTRUCTIONS_MAX) out.instructions = 'instructionsLong';
}

function abilities(form: Record<string, unknown>, out: MockStepErrors): void {
  const tools = Array.isArray(form.tools) ? form.tools.map(record) : [];
  const ids = tools.map((tool) => String(tool.integrationId));
  if (new Set(ids).size !== ids.length) out.tools = 'toolUnknown';
}

/** `validateForm(step, form, { takenNames })`. */
export function validateForm(step: string, form: Record<string, unknown>, taken: string[]) {
  const errors: MockStepErrors = {};
  const all = step === 'review' || step === 'all';
  if (all || step === 'identity') identity(form, taken, errors);
  if (all || step === 'brain') brain(form, errors);
  if (all || step === 'abilities') abilities(form, errors);
  return errors;
}
