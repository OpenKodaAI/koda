import type { KnowledgeItem as KnowledgeRecord } from '../entities/knowledge';
import type { EffortLevel } from '../entities/common';
import type { ID, ISODate } from './common';

/** Visual + behavioural state of an agent's mascot. */
export type AgentMood =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'speaking'
  | 'success'
  | 'error'
  | 'waiting' // needs a decision from the user
  | 'sleeping';

/** Plush silhouettes. */
export type MascotShape =
  'circle' | 'square' | 'diamond' | 'cloud' | 'drop' | 'capsule' | 'star' | 'bean';

/** The closed fur palette. Each name maps to tuned colours in design-system/mascots. */
export type MascotHue =
  | 'coral'
  | 'tangerine'
  | 'honey'
  | 'moss'
  | 'mint'
  | 'lagoon'
  | 'sky'
  | 'iris'
  | 'orchid'
  | 'cocoa'
  | 'fog';

/** The one accessory a mascot may wear. */
export type MascotAccessory =
  | 'none'
  | 'cap'
  | 'tophat'
  | 'beanie'
  | 'crown'
  | 'glasses'
  | 'sunglasses'
  | 'monocle'
  | 'earring'
  | 'cigar'
  | 'bowtie'
  | 'scarf'
  | 'headphones'
  | 'tuft'
  | 'moustache';

/** Everything needed to draw a mascot. Same spec → same character, always. */
export interface MascotSpec {
  /** Drives the fur pattern and blink rhythm, so two identical specs still feel individual. */
  seed: string;
  shape: MascotShape;
  hue: MascotHue;
  accessory: MascotAccessory;
}

/** L04 §5.6 canonical ladder, ascending (`EffortLevel` in the entities). */
export type ReasoningEffort = EffortLevel;
export type PermissionMode = 'ask' | 'auto-edit' | 'full-access' | 'plan';

export interface MemoryEntry {
  id: ID;
  title: string;
  content: string;
  kind: 'fact' | 'preference' | 'project' | 'feedback';
  source: 'user' | 'agent' | 'import';
  updatedAt: ISODate;
  pinned?: boolean;
}

/**
 * Tools that can be connected as a knowledge source. Each value is also an integration brand key
 * understood by `BrandIcon` (`@/design-system/brands`).
 */
export type KnowledgeSourceBrand =
  | 'google-drive'
  | 'dropbox'
  | 'notion'
  | 'confluence'
  | 'github'
  | 'gitlab'
  | 'bitbucket'
  | 'onedrive'
  | 'sharepoint';

/** A connected tool behind a knowledge item: which tool, how much it pulls in, how often it syncs. */
export interface KnowledgeSource {
  brand: KnowledgeSourceBrand;
  /** Pages, files or repos picked in the tool. */
  itemCount: number;
  sync: 'daily';
}

export interface KnowledgeItem {
  readImages?: KnowledgeRecord['readImages'];
  ocrModelId?: string;
  transcribeMedia?: boolean;
  uploadId?: string;
  grant?: string;
  id: ID;
  kind: 'file' | 'link' | 'folder' | 'repo';
  name: string;
  /** URL for links, path for files/folders. */
  location: string;
  sizeBytes?: number;
  status: 'indexed' | 'indexing' | 'failed';
  /** 0–1 while indexing. */
  progress?: number;
  addedAt: ISODate;
  /** Set when the item is a connected tool (`location` then holds the tool's URL). */
  source?: KnowledgeSource;
}

/** Reference material or a script that ships with a skill. */
export interface SkillFile {
  uploadId?: string;
  script?: boolean;
  executable?: boolean;
  name: string;
  sizeBytes: number;
}

/** `global`: in the workspace library, available to every agent. `agent`: one agent only. */
export type SkillScope = 'global' | 'agent';

/** `built-in` skills ship with Koda and are read-only; `custom` ones are written by the team. */
export type SkillSource = 'built-in' | 'custom' | 'imported';

/**
 * A reusable capability an agent loads when its description matches the work at hand:
 * a trigger description, markdown instructions and optional files and tools.
 */
export interface Skill {
  version?: number;
  scriptsTrusted?: boolean;
  available?: boolean;
  missingTools?: string[];
  id: ID;
  /** Slug, unique among the skills one agent can see (e.g. `release-notes`). */
  name: string;
  title: string;
  /** When to use it, in one or two sentences. The agent reads this to decide. */
  description: string;
  /** Markdown body the agent follows once the skill is loaded. */
  instructions: string;
  files: SkillFile[];
  /** Integration ids the skill needs (`github`, `slack`…). */
  tools: ID[];
  scope: SkillScope;
  /** Owner when `scope` is `agent`. */
  agentId?: ID;
  source: SkillSource;
  updatedAt: ISODate;
}

export type RoutineTrigger =
  | {
      kind: 'schedule';
      cron: string;
      label: string;
      /** IANA zone. The fields below come from the Core; the draft leaves them out. */
      tz?: string;
      missed?: 'skip' | 'run-once' | 'catch-up';
      catchUpMax?: number;
      overlap?: 'skip' | 'queue';
    }
  | {
      kind: 'event';
      integrationId: ID;
      event: string;
      label: string;
      accountId?: ID;
      scope?: { kind: EventScopeKind; ids: string[]; query?: string };
      delivery?: 'auto' | 'poll' | 'webhook' | 'stream';
      filter?: string;
      payloadIsRequest?: boolean;
      overlap?: 'skip' | 'queue';
    }
  | {
      kind: 'webhook';
      label: string;
      scheme?: 'koda' | 'standard' | 'github';
      filter?: string;
      payloadIsRequest?: boolean;
      overlap?: 'skip' | 'queue';
    };

export type EventScopeKind =
  'repository' | 'project' | 'team' | 'channel' | 'organization' | 'label' | 'account' | 'resource';

/** Why Koda or the user paused an automation. */
export type AutomationPausedReason =
  | 'user'
  | 'failures'
  | 'agent-missing'
  | 'agent-archived'
  | 'needs-confirmation'
  | 'integration'
  | 'secret'
  | 'import';

/** The copy of an automation that a host keeps running while this computer is off. */
export interface HostInstall {
  hostId: ID;
  state: 'installing' | 'installed' | 'uninstall_owed' | 'desktop';
  revInstalled: number | null;
  revWanted: number;
  desktopFires: boolean;
  lastHostRunAt: ISODate | null;
  desired: 'installed' | 'paused' | 'removed';
  desiredReason?: string;
  observed?: { pausedReason: string; at: ISODate };
  /** The host has not heard the last change yet. */
  controlOwed: boolean;
  /** Since when the host does something else than what is wanted. */
  owedSince?: ISODate;
  /** The code of why the newest version is not there. */
  error?: string;
  lastSyncAt: ISODate | null;
  leaseEndsAt?: ISODate | null;
}

/** What an automation and a routine have in common besides the instruction. */
export interface AutomationSettings {
  pausedReason?: AutomationPausedReason;
  modelId?: ID;
  maxRunSeconds?: number;
  maxRunsPerHour?: number;
  skipIfUnchanged?: boolean;
  precheck?: { argv: string[]; cwd?: string };
  hostId?: ID;
  runsOnHost?: boolean;
  hostInstall?: HostInstall;
  eventDelivery?: {
    mode: 'auto' | 'poll' | 'webhook' | 'stream';
    active: 'poll' | 'webhook' | 'stream';
    latencyKey: string;
    pollSeconds?: number;
  };
  author?: 'user' | 'agent';
  authorRunId?: ID;
}

/** A saved instruction the agent runs on a trigger. */
export interface Routine extends AutomationSettings {
  id: ID;
  name: string;
  instruction: string;
  trigger: RoutineTrigger;
  enabled: boolean;
  lastRunAt?: ISODate;
  nextRunAt?: ISODate;
}

/** What an artifact is, which decides how it is previewed. */
export type ArtifactType =
  | 'sheet' // xlsx, Google Sheets, csv
  | 'pdf'
  | 'image'
  | 'document' // docx, Google Docs
  | 'markdown'
  | 'slides' // pptx, Google Slides
  | 'code'
  | 'page' // a web page (html)
  | 'chart';

/** Whose file format it is: Microsoft Office, Google Workspace, or a plain/open format. */
export type ArtifactSource = 'microsoft' | 'google' | 'plain';

/** Where an artifact came from. */
export interface ArtifactOrigin {
  kind: 'conversation' | 'task';
  /** Conversation id or task id. */
  id: ID;
  /** Human label, e.g. "#launch" or "KODA-44". */
  label: string;
}

export interface Artifact {
  currentVersion?: number;
  state?: 'present' | 'missing' | 'deleted';
  id: ID;
  /** File name shown to the user. */
  title: string;
  /**
   * Coarse kind, kept for older callers (chat cards). New code reads `type`, which is precise
   * (pdf, markdown and chart fold into document / document / image here).
   */
  kind: 'document' | 'page' | 'code' | 'image' | 'sheet' | 'slides';
  type: ArtifactType;
  source: ArtifactSource;
  /** File extension without the dot (`xlsx`, `gsheet`, `md`, `ts`…). */
  extension: string;
  summary: string;
  createdAt: ISODate;
  updatedAt: ISODate;
  sizeBytes: number;
  /** The agent that produced it. */
  agentId: ID;
  origin?: ArtifactOrigin;
  /** Path inside the agent's output folder, e.g. `~/Koda/agents/nova/launch-plan.docx`. */
  path: string;
  /** Images: has an alpha channel (previewed on a checkerboard). */
  transparent?: boolean;
  /** The bytes are still on the host only. */
  onHost?: boolean;
  /** The host that keeps the file. */
  hostId?: ID;
}

/** Preview data for one artifact, by type (mock content in this phase). */
export type ArtifactContent =
  | { type: 'sheet'; sheets: ArtifactSheet[] }
  | { type: 'pdf'; pages: ArtifactDocBlock[][] }
  | { type: 'document'; pages: ArtifactDocBlock[][] }
  | { type: 'markdown'; markdown: string }
  | { type: 'image'; width: number; height: number; transparent: boolean; hue: number }
  | { type: 'slides'; slides: { title: string; bullets: string[] }[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'page'; url: string; title: string; blocks: ArtifactDocBlock[] }
  | { type: 'chart'; labels: string[]; series: { name: string; values: number[] }[] };

export interface ArtifactSheet {
  name: string;
  /** Header row first. Numbers stay numbers so they can be formatted. */
  rows: (string | number | null)[][];
  /** Per-column number format, by column index. */
  formats?: Record<number, 'currency' | 'percent' | 'integer'>;
}

export type ArtifactDocBlock =
  | { kind: 'h1' | 'h2' | 'p'; text: string }
  | { kind: 'list'; items: string[]; ordered?: boolean }
  | { kind: 'table'; rows: string[][] };

/** Disk use of one agent, by category, in bytes. */
export interface StorageBreakdown {
  artifacts: number;
  memory: number;
  knowledge: number;
  cache: number;
}

/** A folder, besides the output folder, the agent may use. */
export interface AllowedDirectory {
  path: string;
  access: 'read' | 'write';
}

export interface AgentStorage {
  /** Sum of the breakdown. */
  usedBytes: number;
  /** `null` = unlimited. */
  limitBytes: number | null;
  breakdown: StorageBreakdown;
  /** Folder the agent writes its outputs to. */
  outputDir: string;
  /** Only write inside the output folder (and the extra folders with write access). */
  restrictToOutputDir: boolean;
  extraDirs: AllowedDirectory[];
  /** When the cache was last cleared. */
  lastCleanedAt?: ISODate;
}

export interface AgentToolGrant {
  integrationId: ID;
  access: 'read' | 'write' | 'off';
  requiresApproval: boolean;
}

export interface AgentPermissions {
  mode: PermissionMode;
  canSendMessages: boolean;
  canSpendMoney: boolean;
  canDeleteFiles: boolean;
  canPublish: boolean;
  /** Who may talk to this agent. */
  audience: 'only-me' | 'workspace' | 'anyone';
}

export interface AgentActivity {
  id: ID;
  at: ISODate;
  kind: 'message' | 'task' | 'routine' | 'memory' | 'error' | 'tool';
  summary: string;
}

export interface Agent {
  counts?: {
    memory: number;
    knowledge: number;
    skills: number;
    routines: number;
    artifacts: number;
  };
  id: ID;
  name: string;
  /** Short role tag shown next to the name, e.g. "Team lead". */
  role: string;
  description: string;
  mascot: MascotSpec;
  mood: AgentMood;
  /**
   * One line describing what the agent is doing now, if anything. From M3 the view mapper renders
   * it from `agents.live` `activity` (an `agent.activity.*` key with params, L10 §3.3).
   */
  activity?: string;
  providerId: ID;
  modelId: ID;
  effort: ReasoningEffort;
  instructions: string;
  memoryEnabled: boolean;
  memory: MemoryEntry[];
  knowledge: KnowledgeItem[];
  tools: AgentToolGrant[];
  /** This agent's own skills (`scope: 'agent'`). Library skills come from `services.skills`. */
  skills: Skill[];
  /** Library skills (global or built-in) this agent has switched off. */
  disabledSkills: ID[];
  routines: Routine[];
  artifacts: Artifact[];
  storage: AgentStorage;
  permissions: AgentPermissions;
  recentActivity: AgentActivity[];
  /** 0–1 share of the context window in use (`agents.live` `contextUsage`); null = unknown. */
  contextUsage: number | null;
  /** M3: from `agents.live` `workingCount` (non-terminal runs). */
  workingCount: number;
  createdAt: ISODate;
  /** Over the last seven days, for the agent overview. */
  stats?: AgentStats;
}

export interface AgentStats {
  messages: number;
  tasksDone: number;
}

/**
 * An agent setup the user saved to reuse (from an agent's ⋯ menu or at the end of creating one).
 * Identity and skills always; the brain and tools when the source had them.
 */
export interface AgentTemplate {
  id: ID;
  /** The template's own name, unique among the user's templates. */
  name: string;
  role: string;
  description: string;
  mascot: MascotSpec;
  /** Skill names: library skills stay on; unknown names become the new agent's own skills. */
  skills: string[];
  savedAt: ISODate;
  providerId?: ID;
  modelId?: ID;
  effort?: ReasoningEffort;
  instructions?: string;
  tools?: AgentToolGrant[];
}

/** A teammate onboarding suggests for a first team. Not a template; never listed as one. */
export interface StarterAgent {
  id: ID;
  /** English fallback; onboarding translates it by id. */
  name: string;
  role: string;
  mascot: MascotSpec;
}
