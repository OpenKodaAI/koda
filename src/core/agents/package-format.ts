import * as z from 'zod';
import {
  AgentNameSchema,
  AgentRoleSchema,
  AgentSchema,
  AgentPatchSchema,
  AgentPermissionsSchema,
  AgentToolGrantSchema,
  FormKnowledgeItemSchema,
  InstructionsSchema,
} from '@koda/contracts/entities/agent';
import { ReviewTriggerSchema } from '@koda/contracts/entities/agent-import';
import { KnowledgeItemSchema } from '@koda/contracts/entities/knowledge';
import { MemoryTextSchema } from '@koda/contracts/entities/memory';
import { ModelIdSchema, ModelSlugSchema, splitModelId } from '@koda/contracts/entities/model';
import { SkillSlugSchema } from '@koda/contracts/entities/skills';
import { KodaError } from '../kernel';

export const MAX_MANIFEST = 1024 * 1024;
export function invalid(): never {
  throw new KodaError('import.invalid');
}

function portableModel(id: string | null) {
  return id && ModelIdSchema.safeParse(id).success ? (splitModelId(id)?.slug ?? null) : id;
}

const patch = AgentPatchSchema.shape;
const model = ModelSlugSchema.or(ModelIdSchema)
  .nullable()
  .transform(portableModel)
  .pipe(ModelSlugSchema.nullable());
const brain = z.object({
  modelId: model.default(null),
  fallbackModelId: model.default(null),
  fallbackAllowCrossing: z.boolean().default(false),
  temperature: patch.temperature.default(null),
  maxOutputTokens: patch.maxOutputTokens.default(null),
  effort: AgentSchema.shape.effort.default('medium'),
  autoCompact: AgentSchema.shape.autoCompact.default('auto'),
  memoryEnabled: z.boolean().default(true),
  knowledgeAutoInject: z.boolean().default(true),
});
const defaults = {
  mode: 'ask',
  canSendMessages: false,
  canSpendMoney: false,
  canDeleteFiles: false,
  canPublish: false,
  audience: 'only-me',
  externalMemory: 'off',
  externalKnowledge: false,
  browserProfile: 'own',
  externalRuntimeAcks: [],
} as const;
const permissions = AgentPermissionsSchema.omit({ externalRuntimeAcks: true })
  .partial()
  .transform((value) =>
    AgentPermissionsSchema.parse({
      ...defaults,
      ...value,
      externalRuntimeAcks: [],
      browserProfile: value.browserProfile === 'shared' ? 'shared' : 'own',
    }),
  );

export const routineSchema = z.object({
  name: z.string().min(1).max(80),
  instruction: z.string().min(1).max(20_000),
  trigger: ReviewTriggerSchema.strip().optional(),
});
export type Routine = z.output<typeof routineSchema>;

function remote(input: string | undefined) {
  if (!input) return;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  return url;
}

function portableLocation(item: { origin: string; location?: string | undefined }) {
  const url = remote(item.location);
  switch (item.origin) {
    case 'url':
      return url?.href ?? invalid();
    case 'git':
      return url?.protocol === 'https:' ? url.href : undefined;
    case 'connector':
      return url?.origin;
    default:
      return undefined;
  }
}

const identity = z.object({
  name: AgentNameSchema,
  role: AgentRoleSchema,
  description: AgentSchema.shape.description.default(''),
});
const origins = { file: 'upload', link: 'url', folder: 'local-folder', repo: 'git' } as const;
const knowledge = z
  .object({
    kind: FormKnowledgeItemSchema.shape.kind,
    origin: KnowledgeItemSchema.shape.origin.optional(),
    name: KnowledgeItemSchema.shape.name,
    location: KnowledgeItemSchema.shape.location.optional(),
    source: KnowledgeItemSchema.shape.source.unwrap().strip().optional(),
  })
  .transform(({ kind, origin = origins[kind], name, location, source }) => {
    if (origin !== 'connector' && origin !== origins[kind]) invalid();
    const value = portableLocation({ origin, location });
    return {
      kind,
      name,
      origin,
      ...(value ? { location: value } : {}),
      ...(origin === 'connector' && source ? { source } : {}),
    };
  });

const memory = MemoryTextSchema.strip().extend({ pinned: z.boolean().default(false) });
const agent = z.object({
  identity,
  mascot: AgentSchema.shape.mascot,
  brain,
  instructions: InstructionsSchema,
  tools: z.array(AgentToolGrantSchema.strip()).max(200).default([]),
  permissions: permissions.prefault({}),
  limits: patch.limits.unwrap().strip().default({}),
  disabledSkills: AgentSchema.shape.disabledSkills.default([]),
  librarySkills: z.array(SkillSlugSchema).max(500).default([]),
  routines: z.array(routineSchema).max(20).default([]),
  knowledge: z.array(knowledge).max(200).default([]),
  memory: z.array(memory).max(10_000).optional(),
});

const envelope = z.object({ kodaAgent: z.literal(1), exportedAt: z.iso.datetime(), agent });
export type PortableAgent = z.output<typeof agent>;

export function parsePackage(input: unknown) {
  const version = z.object({ kodaAgent: z.int() }).safeParse(input);
  if (version.success && version.data.kodaAgent !== 1)
    throw new KodaError('import.version_unsupported');
  const result = envelope.safeParse(input);
  if (!result.success) invalid();
  return result.data;
}

export function encodePackage(input: unknown) {
  const bytes = Buffer.from(JSON.stringify(parsePackage(input)));
  if (bytes.length > MAX_MANIFEST) throw new KodaError('import.too_large');
  return bytes;
}

/** Parse before redaction. A JSON escape must not conceal a protected value. */
export function decodePackage(bytes: Buffer, redact: (value: string) => string) {
  if (bytes.length > MAX_MANIFEST) throw new KodaError('import.too_large');
  let redacted = false;
  let decoded: unknown;
  try {
    decoded = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      (_, value: unknown) => {
        if (typeof value !== 'string') return value;
        const safe = redact(value);
        if (safe !== value) redacted = true;
        return safe;
      },
    ) as unknown;
  } catch {
    invalid();
  }
  return { envelope: parsePackage(decoded), redacted };
}
