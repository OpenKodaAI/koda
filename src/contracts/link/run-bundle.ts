import * as z from 'zod';
import {
  AgentLimitsSchema,
  AgentToolGrantsSchema,
  ReasoningEffortSchema,
} from '../entities/agent-parts';
import { AutomationIdSchema } from '../entities/automation-runs';
import { PermissionModeSchema } from '../entities/common';
import { AccountIdSchema } from '../entities/integrations';
import { KnowledgeIdSchema } from '../entities/knowledge';
import { McpLaunchSchema, McpServerIdSchema } from '../entities/mcp';
import { MemoryIdSchema, MemoryScopeSchema, MemoryTextSchema } from '../entities/memory';
import { MessageBlockSchema } from '../entities/message-blocks';
import { ModelIdSchema, ModelProfileSchema } from '../entities/model';
import { PriceRuleIdSchema, PriceRuleSchema } from '../entities/price';
import { CliRuntimeSchema, ConnectionKindSchema, CredentialIdSchema } from '../entities/provider';
import { InstructionSourceSchema, MessageIdSchema, RunTriggerSchema } from '../entities/session';
import { LocaleSchema } from '../entities/settings';
import { SkillFormSchema, SkillIdSchema } from '../entities/skills';
import { TaskIdSchema } from '../entities/tasks';
import { ToolClassSchema } from '../entities/tool';
import { AutoCompactSchema, ConversationIdSchema } from '../entities/conversation';
import { idSchema } from '../schemas/id-schema';
import { PrincipalSchema } from '../schemas/principal';
import { SETTINGS_REGISTRY } from '../settings';
import { BundleLoginSchema, hasLogins } from './logins';
import { RunGuardrailsSchema } from './policy';
import {
  AgentRef,
  BlobIdSchema,
  CallIdSchema,
  Count,
  CredentialKindSchema,
  CredentialRefSchema,
  Label,
  LinkFileSchema,
  MESSAGE_FILES,
  Micro,
  Ms,
  RunRef,
  SessionRef,
  Sha256Schema,
  Text,
  ToolOwnerIdSchema,
} from './shared';

/**
 * Everything a host needs to run by itself (L24b §5.15). It is stored with the run, so it holds no
 * secret: `credentialRefs` names what `hostlink.runs.credentials` sends afterwards. The bytes it
 * names travel first, as blobs.
 */
const RemotePath = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => !value.includes('\0'));
const EnvEntry = z.union([
  z.strictObject({ key: Text(255), value: Text(32_768) }),
  z.strictObject({ key: Text(255), ref: CredentialRefSchema }),
]);
/** A path inside the skill: no absolute one, no way out. */
const RelativePath = z
  .string()
  .min(1)
  .max(1_024)
  .refine((value) => !/^[/\\]|^[A-Za-z]:|\0/.test(value))
  .refine((value) => !value.split(/[/\\]/).includes('..'));

/**
 * Where a run works: a checkout of a project that the person trusts (L20 §5.1, R4907). The host
 * looks at the configuration of Git by itself, and refuses the run when it is not the approved one.
 */
export const BundleCheckoutSchema = z.strictObject({
  folder: RemotePath,
  /** The main checkout. It is `folder` itself when the run works there. */
  project: RemotePath,
  gitConfigHash: Sha256Schema,
  /** Who commits. Without it, the user that Git on the host knows. A key never goes there. */
  profile: z
    .strictObject({
      id: idSchema('gpr'),
      name: Text(256),
      email: Text(320),
      signing: z.enum(['none', 'ssh', 'gpg']),
    })
    .optional(),
  /** Whether a commit names the agent. */
  coAuthor: z.boolean(),
});

/**
 * What a person or a run says to the host. The desktop names the message, and the host keeps the
 * name, so the message that waits and the one that comes back are the same one (R4879).
 */
export const LinkInputSchema = z.strictObject({
  messageId: MessageIdSchema,
  /** `system` for the words of an automation or a task. */
  author: z.enum(['user', 'system']),
  blocks: z.array(MessageBlockSchema).max(200),
  attachments: z.array(LinkFileSchema).max(MESSAGE_FILES),
  replyToId: MessageIdSchema.optional(),
});

export const BundleModelSchema = z.strictObject({
  role: z.enum(['primary', 'fallback', 'title', 'compaction', 'tool']),
  modelId: ModelIdSchema,
  /** The model as this desktop knows it, so a host needs no catalogue (R4578). */
  profile: ModelProfileSchema,
  connection: z.strictObject({
    kind: ConnectionKindSchema,
    brand: Label,
    label: Text(80),
    baseUrl: Text(2_048).optional(),
  }),
  /** Absent for a connection without a credential. */
  credentialRef: CredentialRefSchema.optional(),
  /** A model of an agent program: the login there that it runs with, one of `logins`. */
  loginId: CredentialIdSchema.optional(),
});

export const BundleMcpServerSchema = z.strictObject({
  id: McpServerIdSchema,
  name: Label,
  launch: McpLaunchSchema,
  args: z.array(z.union([Text(32_768), z.strictObject({ ref: CredentialRefSchema })])).max(512),
  cwd: RemotePath.optional(),
  env: z.array(EnvEntry).max(256),
  /** What the person approved. The host starts nothing else (L15 §5.15). */
  pins: z.strictObject({
    files: z.array(z.strictObject({ path: RemotePath, sha256: Sha256Schema })).max(512),
    integrity: Text(512).optional(),
    lockHash: Sha256Schema.optional(),
    lock: BlobIdSchema.optional(),
    lockedDependencies: Count.optional(),
  }),
  sandbox: z.boolean(),
  sandboxHosts: z.array(Text(2_048)).max(128),
  runInstallScripts: z.boolean(),
  idleStopMs: Ms,
  concurrency: z.int().min(1).max(32),
  callTimeoutMs: z.int().min(5_000).max(1_800_000),
});

/**
 * A tool of an MCP server that the person approved. `host` runs where the run does, `home` on the
 * desktop (L24b §5.20, R4961). The definition is the text of a third party as canonical JSON. An
 * integration that has no server is here with its account, and only when its token stays (R4985):
 * a connector that works on the host needs no entry.
 */
export const BundleMcpToolSchema = z.strictObject({
  /** `mcp_` for a server, `acc_` for an account. */
  serverId: ToolOwnerIdSchema,
  name: Label,
  definition: Text(262_144),
  /** What the person added to its classes. */
  raised: z.array(ToolClassSchema).max(9),
  via: z.enum(['host', 'home']),
});

/** An account that the agent may use. Its values come afterwards, by reference (L16 §5.11). */
export const BundleAccountSchema = z.strictObject({
  integrationId: Label,
  accountId: AccountIdSchema,
  label: Text(200),
  externalId: Text(512),
  baseUrl: Text(2_048)
    .refine((url) => !/^[^/]*\/\/[^/]*@/.test(url))
    .optional(),
  region: Text(64).optional(),
  /** The place in the sign-in methods of the catalogue. Accounts store it, so that list only grows. */
  method: z.int().min(0),
  credentials: z.array(z.strictObject({ field: Text(64), ref: CredentialRefSchema })).max(8),
  via: z.enum(['host', 'home']),
  /** The only computer that Git gets this account for (L20 §5.6). */
  forgeHost: Text(253).optional(),
});

/** A skill the agent may load, with what the index of a prompt says about it (R4887). */
export const BundleSkillSchema = SkillFormSchema.pick({
  name: true,
  title: true,
  description: true,
  tools: true,
})
  .extend({
    id: SkillIdSchema,
    version: z.int().min(1),
    /** A skill of the agent hides one of the library that has the same name. */
    scope: z.enum(['agent', 'library']),
    trusted: z.boolean(),
    instructions: BlobIdSchema,
    files: z
      .array(
        z.strictObject({
          path: RelativePath,
          blobId: BlobIdSchema,
          sizeBytes: Count,
          executable: z.boolean(),
          script: z.boolean(),
        }),
      )
      .max(50),
  })
  .strict();

/** A pinned memory. The text is as long as a memory may be (L11). */
export const BundleMemorySchema = MemoryTextSchema.extend({
  id: MemoryIdSchema,
  scope: MemoryScopeSchema,
  tainted: z.boolean(),
}).strict();

/** What the run may ask of the desktop, and for which targets (L24b §3.2, §5.19). */
export const HomeGrantsSchema = z.strictObject({
  tools: z.array(Label).max(1_000),
  memoryAgentId: AgentRef.optional(),
  knowledgeItemIds: z.array(KnowledgeIdSchema).max(10_000),
  taskId: TaskIdSchema.optional(),
  skillIds: z.array(SkillIdSchema).max(1_000),
  routineIds: z.array(AutomationIdSchema).max(1_000),
  workerAgentIds: z.array(AgentRef).max(1_000),
  mcp: z
    .array(z.strictObject({ serverId: ToolOwnerIdSchema, tools: z.array(Label).max(1_000) }))
    .max(256),
  /** Sign-ins the agent may have filled on that host (L23 §5.11). */
  vaultEntries: z.array(CredentialRefSchema).max(256),
});

const shared = {
  v: z.literal(1),
  agent: z.strictObject({
    id: AgentRef,
    name: Label,
    role: Text(200),
    instructions: Text(200_000),
    /** What the settings of this desktop say about every answer (R4885). */
    locale: LocaleSchema,
    timeZone: Text(64),
    userName: Text(200),
    temperature: z.number().min(0).max(2).optional(),
    maxOutputTokens: z.int().min(256).optional(),
    compactPolicy: z.enum(['auto', 'off']),
    runtime: z.union([z.literal('native'), CliRuntimeSchema]),
    effort: ReasoningEffortSchema.optional(),
    permissionMode: PermissionModeSchema,
    limits: AgentLimitsSchema,
  }),
  /** The logins that the models of an agent program use there (L05 §5.14.3). */
  logins: z.array(BundleLoginSchema).max(8),
  models: z.array(BundleModelSchema).min(1).max(32),
  /** Models of the chain that this host cannot use. It names them and never asks them (R4967). */
  blockedModels: z.array(ModelIdSchema).max(8).optional(),
  skills: z.array(BundleSkillSchema).max(200),
  memory: z.array(BundleMemorySchema).max(1_000),
  tools: z.strictObject({
    names: z.array(Label).max(1_000),
    /** What the person added to the classes of a tool. The host never decides with less (R4901). */
    classes: z
      .array(z.strictObject({ tool: Label, classes: z.array(ToolClassSchema).min(1).max(9) }))
      .max(1_000),
    grants: AgentToolGrantsSchema,
    accounts: z.array(BundleAccountSchema).max(200),
    mcpServers: z.array(BundleMcpServerSchema).max(64),
    mcpTools: z.array(BundleMcpToolSchema).max(1_000),
    env: z.array(EnvEntry).max(256),
  }),
  guardrails: RunGuardrailsSchema,
  /** What the settings of this desktop say about browser and screen (L23 §2.4). Absent: the defaults. */
  computer: z
    .strictObject({
      headless: SETTINGS_REGISTRY['computer.browser.headless'].schema,
      idleMinutes: SETTINGS_REGISTRY['computer.browser.contextIdleMinutes'].schema,
      browserMinutes: SETTINGS_REGISTRY['computer.browser.maxSessionMinutes'].schema,
      takeOverMinutes: SETTINGS_REGISTRY['computer.browser.takeOverMinutes'].schema,
      desktopMinutes: SETTINGS_REGISTRY['computer.desktop.maxSessionMinutes'].schema,
      desktopActions: SETTINGS_REGISTRY['computer.desktop.maxActions'].schema,
      typeDelayMs: SETTINGS_REGISTRY['computer.desktop.typeDelayMs'].schema,
    })
    .optional(),
  home: HomeGrantsSchema,
  budget: z.strictObject({
    /** Null when the person set no budget for a run. */
    runCapMicroUsd: Micro.nullable(),
    /** What is left for models without a price (L09 §5.13). Null when nothing limits them. */
    runCapTokens: z.int().min(0).nullable(),
    basis: z.enum(['billable', 'equivalent']),
    periodCapMicroUsd: Micro.nullable(),
    maxWallMs: z.int().min(1),
    maxTurns: z.int().min(1),
  }),
  /** The price of every model above, so the host counts as the desktop does. */
  prices: z
    .array(
      z.strictObject({
        id: PriceRuleIdSchema,
        version: z.int().min(1),
        modelId: ModelIdSchema,
        rule: PriceRuleSchema,
      }),
    )
    .max(256),
  credentialRefs: z
    .array(z.strictObject({ ref: CredentialRefSchema, kind: CredentialKindSchema }))
    .max(512),
};

/** Every reference the bundle uses must be one it declares, or the run would wait for ever. */
function undeclaredRefs(bundle: {
  models: { credentialRef?: string | undefined }[];
  tools: {
    accounts: { credentials: object[] }[];
    env: object[];
    mcpServers: { args: (string | object)[]; env: object[] }[];
  };
  credentialRefs: { ref: string }[];
}): string[] {
  const declared = new Set(bundle.credentialRefs.map(({ ref }) => ref));
  const entries = [
    ...bundle.tools.env,
    ...bundle.tools.accounts.flatMap(({ credentials }) => credentials),
    ...bundle.tools.mcpServers.flatMap(({ args, env }) => [...args, ...env]),
  ];
  const used = [
    ...bundle.models.flatMap(({ credentialRef }) => (credentialRef ? [credentialRef] : [])),
    ...entries.flatMap((entry) =>
      typeof entry === 'object' && 'ref' in entry && typeof entry.ref === 'string'
        ? [entry.ref]
        : [],
    ),
  ];
  return used.filter((ref) => !declared.has(ref));
}
const declared = { path: ['credentialRefs'] };
type McpPart = Pick<z.infer<typeof shared.tools>, 'mcpServers' | 'mcpTools'>;
/** A tool that runs there belongs to a server that starts there. */
const hasServers = ({ tools }: { tools: McpPart }) => {
  const servers = new Set<string>(tools.mcpServers.map(({ id }) => id));
  return tools.mcpTools.every(({ via, serverId }) => via === 'home' || servers.has(serverId));
};
const served = { path: ['tools', 'mcpTools'] };
interface Chain {
  models: { modelId: string }[];
  blockedModels?: string[] | undefined;
}
const keepsApart = ({ models, blockedModels = [] }: Chain) =>
  !models.some(({ modelId }) => blockedModels.includes(modelId));
const blocked = { path: ['blockedModels'] };
/** An account in that list stays at the desktop, and the run was given it. */
const hasAccounts = ({
  tools,
  home,
}: {
  tools: McpPart & { accounts: { accountId: string }[] };
  home: Pick<HomeGrants, 'mcp'>;
}) => {
  const given = new Set<string>([
    ...tools.accounts.map(({ accountId }) => accountId),
    ...home.mcp.map(({ serverId }) => serverId),
  ]);
  return tools.mcpTools.every(
    ({ via, serverId }) =>
      !AccountIdSchema.safeParse(serverId).success || (via === 'home' && given.has(serverId)),
  );
};

export const RunBundleV1Schema = z
  .strictObject({
    ...shared,
    run: z.strictObject({
      id: RunRef,
      trigger: RunTriggerSchema,
      principal: PrincipalSchema,
      instructionSource: InstructionSourceSchema,
      unattended: z.boolean(),
      input: LinkInputSchema,
      /**
       * Set for a worker that a run on this host asked for (L24b §5.32). The desktop fills it from
       * its own rows, never from what the host said about the caller.
       */
      worker: z
        .strictObject({
          parentRunId: RunRef,
          rootRunId: RunRef,
          /** The call that asked, so that the host knows who waits for the result. */
          callId: CallIdSchema,
          depth: z.int().min(1),
          chainDepth: Count,
        })
        .optional(),
    }),
    session: z.strictObject({
      conversationId: ConversationIdSchema,
      /** Null for the first run of a session there. */
      hostSessionId: SessionRef.nullable(),
      seed: z.union([z.literal('none'), z.strictObject({ historyBlobId: BlobIdSchema })]),
      /** The place of the next message, so that a new session there goes on behind the old ones. */
      nextOrd: z.int().min(1),
      /** When the conversation compacts by itself, as the person chose it. */
      autoCompact: AutoCompactSchema,
    }),
    checkout: BundleCheckoutSchema.optional(),
  })
  .refine((bundle) => undeclaredRefs(bundle).length === 0, declared)
  .refine(hasServers, served)
  .refine(keepsApart, blocked)
  .refine(hasLogins, { path: ['logins'] })
  .refine(hasAccounts, served);

/** The bundle of an installed automation: each run of it gets its own `run` and `session`. */
export const RunTemplateV1Schema = z
  .strictObject({ ...shared, checkout: BundleCheckoutSchema.optional() })
  .refine((bundle) => undeclaredRefs(bundle).length === 0, declared)
  .refine(hasServers, served)
  .refine(keepsApart, blocked)
  .refine(hasLogins, { path: ['logins'] })
  .refine(hasAccounts, served);

/** The bytes that a bundle names. They are on the host before its run starts. */
export function blobsOfBundle(bundle: RunBundleV1): string[] {
  const { seed } = bundle.session;
  const ids = [
    ...bundle.run.input.attachments.map(({ blobId }) => blobId),
    ...blobsOfTemplate(bundle),
    ...(seed === 'none' ? [] : [seed.historyBlobId]),
  ];
  return [...new Set(ids)];
}

/** The same for the content of an install, without a run and its history. */
export const blobsOfTemplate = ({ skills, tools }: RunTemplateV1): string[] => [
  ...skills.flatMap(({ instructions, files }) => [
    instructions,
    ...files.map(({ blobId }) => blobId),
  ]),
  ...tools.mcpServers.flatMap(({ pins }) => (pins.lock ? [pins.lock] : [])),
];

export type RunBundleV1 = z.infer<typeof RunBundleV1Schema>;
export type BundleCheckout = z.infer<typeof BundleCheckoutSchema>;
export type BundleModel = z.infer<typeof BundleModelSchema>;
export type BundleMcpServer = z.infer<typeof BundleMcpServerSchema>;
export type BundleMcpTool = z.infer<typeof BundleMcpToolSchema>;
export type BundleAccount = z.infer<typeof BundleAccountSchema>;
export type BundleSkill = z.infer<typeof BundleSkillSchema>;
export type BundleMemory = z.infer<typeof BundleMemorySchema>;
export type LinkInput = z.infer<typeof LinkInputSchema>;
export type RunTemplateV1 = z.infer<typeof RunTemplateV1Schema>;
export type HomeGrants = z.infer<typeof HomeGrantsSchema>;
