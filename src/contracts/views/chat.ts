import type { ServiceBlockEntity, ServiceItemEntity } from '../entities/service-card';
import type { Id } from '../ids';
import type { UploadFlags } from '../entities/uploads';
import type { ID, ISODate, Tone } from './common';
import type { PermissionMode, ReasoningEffort } from './agent';
import type {
  ComputerActionClass,
  ComputerEndReason,
  ComputerKind,
  ComputerPause,
  ComputerState,
  ComputerTakeover,
} from './computer';

export type ConversationKind =
  | 'dm' // one agent
  | 'channel' // several agents, one lead
  | 'session'; // coding session inside a project worktree

export interface Conversation {
  id: ID;
  kind: ConversationKind;
  title: string;
  /** Short tag shown beside the title (channel topic, agent role). */
  tag?: string;
  agentIds: ID[];
  leadAgentId?: ID;
  preview: string;
  updatedAt: ISODate;
  unread: number;
  pinned?: boolean;
  /** Set for coding sessions. */
  worktreeId?: ID;
  notEnforced?: string[];
  modelId?: ID;
  /** The session of the conversation is the copy of one on a host (L24b §5.24). */
  mirror?: { hostId: ID; syncState: 'live' | 'behind' | 'detached' };
}

export type ToolCallStatus = 'running' | 'done' | 'failed';

/** One row inside a collapsed "Worked for 38s" group. */
export interface ToolCall {
  id: ID;
  kind: 'read' | 'edit' | 'create' | 'delete' | 'run' | 'search' | 'web' | 'think' | 'tool';
  /** Verb shown in the row: "Read", "Edited", "Running". */
  label: string;
  /** M3: the message key the Core sends; the view mapper translates it into `label` (L08 §9.3). */
  labelKey?: string;
  /** File path, command or query — rendered in mono. */
  target?: string;
  status: ToolCallStatus;
  added?: number;
  removed?: number;
  output?: string;
  /** Of an action in the browser or on the screen (L23 §9). */
  actionClass?: ComputerActionClass;
  /** Blob of the picture after the action. */
  frame?: ID;
}

export interface FormField {
  id: ID;
  /**
   * `secret` (M3, L08 §9.3) is write-only: the renderer submits it through `secrets.submitRequested`
   * and never echoes it into the transcript.
   */
  kind:
    'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'number' | 'date' | 'toggle' | 'secret';
  label: string;
  dateTime?: boolean | undefined;
  placeholder?: string;
  help?: string;
  required?: boolean;
  options?: { value: string; label: string; description?: string }[];
  defaultValue?: string | number | boolean | string[];
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  oldNumber?: number;
  newNumber?: number;
  content: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  binary?: boolean;
  truncated?: boolean;
  path: string;
  previousPath?: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  language: string;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

/**
 * Icon keys a block may name (cards, list rows, link stacks). Features map each key to one icon;
 * the domain never references an icon library.
 */
export type BlockIcon =
  | 'file'
  | 'doc'
  | 'sheet'
  | 'slides'
  | 'image'
  | 'video'
  | 'code'
  | 'link'
  | 'task'
  | 'pull-request'
  | 'issue'
  | 'pipeline'
  | 'calendar'
  | 'mail'
  | 'person'
  | 'location'
  | 'package'
  | 'chart'
  | 'book'
  | 'bug'
  | 'rocket';

/** Leading visual of a card or list row. */
export type BlockVisual =
  | { kind: 'icon'; icon: BlockIcon }
  | { kind: 'brand'; brand: string }
  | { kind: 'agent'; agentId: ID }
  | { kind: 'person'; name: string };

/** A button or link at the end of a card or row. */
export interface BlockAction {
  label: string;
  /** In-app route (`/tasks/task-1`) or an external URL. */
  href?: string;
}

/** A remote image not loaded (L03 §5.10): the "Load image from <host>" placeholder. */
export interface RemoteImage {
  url: string;
  host: string;
}

/** Open Graph data of a shared URL, resolved when the message was written. */
export interface LinkPreview {
  url: string;
  /** `og:site_name`, or the host. */
  site: string;
  title: string;
  description?: string;
  /** `og:image`: a data URL or a `koda-blob://` URL (L08 §9.3); never a remote load. */
  image?: string;
  /** `og:image` of a host not allow-listed: click-to-load placeholder, never a direct load. */
  remoteImage?: RemoteImage;
  imageAlt?: string;
  /** Small site icon (data URL). */
  favicon?: string;
  /** A known brand key draws its real logo instead of the favicon. */
  brand?: string;
  author?: string;
  publishedAt?: ISODate;
  /** `og:video`: shows a poster with a play button and the duration. */
  video?: { durationSeconds: number };
}

export interface LinkBlock extends LinkPreview {
  type: 'link';
  /** `large`: image on top (default when there is an image). `compact`: thumbnail on the right. */
  layout?: 'large' | 'compact';
}

/** One image or video in a gallery. `src` is the image, or the video's poster. */
export interface MediaItem {
  id: ID;
  /** An empty `data:,` when the item is only a `remote` placeholder. */
  src: string;
  /** A remote image not loaded: click-to-load placeholder (L03 §5.10). */
  remote?: RemoteImage;
  alt: string;
  width: number;
  height: number;
  /** Set for videos. */
  video?: { durationSeconds: number };
}

export interface CardItem {
  id: ID;
  title: string;
  /** One supporting sentence. */
  description?: string;
  /** Counts, dates, owners: joined with `·` on one line. */
  meta?: string;
  /** Cover image (data URL). Without one, `visual` is drawn on a tile. */
  image?: string;
  /** A cover of a host not allow-listed: click-to-load placeholder (L03 §5.10). */
  remoteImage?: RemoteImage;
  visual?: BlockVisual;
  action?: BlockAction;
}

export interface CardsBlock {
  type: 'cards';
  title?: string;
  /** `grid` wraps in two or three columns; `carousel` scrolls sideways. */
  layout: 'grid' | 'carousel';
  cards: CardItem[];
}

export interface ListItem {
  id: ID;
  title: string;
  secondary?: string;
  meta?: string;
  visual?: BlockVisual;
  action?: BlockAction;
  /** Set on checklists: the row gets a checkbox. */
  checked?: boolean;
}

export interface ListBlock {
  type: 'list';
  title?: string;
  items: ListItem[];
  /** Rows shown before "Show N more". Default 5. */
  limit?: number;
}

export interface StatItem {
  label: string;
  /** Already formatted ("$12.4k", "4,812", "17.3%"). */
  value: string;
  delta?: {
    /** Formatted change ("+12%", "−3"). */
    value: string;
    direction: 'up' | 'down' | 'flat';
    /** Whether the change is good news; colours the delta. Default: up is good. */
    good?: boolean;
  };
  /** Recent values for a filled sparkline. */
  trend?: number[];
  hint?: string;
}

export interface StatsBlock {
  type: 'stats';
  title?: string;
  items: StatItem[];
}

export interface ChartSeriesData {
  name: string;
  values: number[];
  /** A brand key (provider, integration) colours the series with the brand's colour. */
  brand?: string;
}

export interface ChartBlock {
  type: 'chart';
  title: string;
  /** One sentence under the title (period, source). */
  description?: string;
  chart: 'line' | 'bar' | 'area' | 'donut';
  /** Bars and areas stack their series. */
  stacked?: boolean;
  series: ChartSeriesData[];
  labels: string[];
  /** Suffix of every value ("%", "ms"). */
  unit?: string;
  /** Value format: `percent` takes 0–100 values, `currency` is USD. Default `number`. */
  format?: 'number' | 'percent' | 'currency' | 'tokens';
}

/** Every rich element a message can contain. Rendered by features/chat BlockRenderer. */
/** The card of a service, and one item on it. The Core builds both from what the service said. */
export type ServiceBlock = ServiceBlockEntity;
export type ServiceItem = ServiceItemEntity;

export type MessageBlock =
  | {
      type: 'mcp-app';
      serverId: ID;
      resourceUri: string;
      frameBlobId: ID;
      connectDomains?: string[] | undefined;
      toolCallId?: ID | undefined;
    }
  | { type: 'text'; markdown: string }
  | { type: 'code'; language: string; code: string; filename?: string }
  | { type: 'diff'; file: DiffFile }
  | {
      /** A gallery of images and videos (mosaic, opens in a lightbox). */
      type: 'images';
      images: MediaItem[];
    }
  | {
      type: 'audio';
      title: string;
      durationSeconds: number;
      waveform: number[];
      blobId?: ID;
      src?: string;
      transcript?: string;
    }
  | LinkBlock
  | {
      /** Several links shared together: rendered as one tidy stack. */
      type: 'links';
      links: LinkPreview[];
    }
  | CardsBlock
  | ListBlock
  | StatsBlock
  | { type: 'file'; name: string; sizeBytes: number; mime: string; blobId?: ID }
  | { type: 'table'; columns: string[]; rows: string[][]; caption?: string }
  | ChartBlock
  | {
      /** The agent asks before doing something consequential. */
      type: 'decision';
      id: ID;
      expiresAt?: string | null;
      closedReason?: 'expired' | 'cancelled';
      title: string;
      description?: string;
      /** What exactly will happen, shown in a quiet inset. */
      details?: { label: string; value: string }[];
      options: {
        id: ID;
        label: string;
        description?: string;
        tone?: Tone;
        recommended?: boolean;
      }[];
      /** Set once answered. */
      resolvedOptionId?: ID;
    }
  | {
      type: 'form';
      id: ID;
      expiresAt?: string | null;
      closedReason?: 'expired' | 'cancelled';
      title: string;
      description?: string;
      fields: FormField[];
      submitLabel: string;
      submitted?: boolean;
      /** Agent-origin Secure Form (L03 §5.4): where the value may go, and who asked. */
      targetOrigin?: string;
      requestingAgentId?: ID;
    }
  | { type: 'task'; taskId: ID }
  | { type: 'agents'; agentIds: ID[] }
  | { type: 'channel'; conversationId: ID }
  | { type: 'pull-request'; repoId: ID; number: number }
  | { type: 'ci'; repoId: ID; pipelineId: ID }
  | { type: 'issue'; repoId: ID; number: number }
  | { type: 'artifact'; artifactId: ID; agentId: ID }
  /** What a tool of an integration found or did (L08 §9.4). */
  | ServiceBlock
  | {
      type: 'sources';
      sources: (Pick<LinkPreview, 'title' | 'url' | 'site' | 'brand' | 'favicon'> & {
        ref?: string;
      })[];
    }
  | {
      type: 'memory';
      text: string;
      memoryId?: string;
      approvalId?: string;
      status?: 'saved' | 'updated' | 'pending' | 'rejected';
      warning?: 'memory.pin_limit';
    }
  | {
      /** What went wrong. The Core gives `code` and `message`; without them, `title` and `detail`. */
      type: 'error';
      title: string;
      detail: string;
      retryable: boolean;
      code?: string;
      message?: { key: string; params?: Record<string, string | number> };
    }
  | {
      /** Collapsed reasoning + tool calls between replies. */
      type: 'work';
      durationSeconds: number;
      status: 'running' | 'done';
      calls: ToolCall[];
    }
  | {
      /** A sub-agent started by a coordinator, or an update from it. */
      type: 'worker';
      event: 'started' | 'update' | 'finished' | 'failed' | 'stopped' | 'cancelled';
      workerId?: ID;
      workerConversationId?: ID;
      detached?: boolean;
      name: string;
      providerId: ID;
      /** Model id or slug the worker runs on (draws its logo). */
      model?: string;
      conversationId?: ID;
      at: ISODate;
      summary?: string;
    }
  | {
      type: 'plan';
      title: string;
      steps: { label: string; status: 'pending' | 'active' | 'done' }[];
    }
  | {
      /** The browser or the screen while an agent uses it. */
      type: 'computer';
      computerSessionId: ID;
      kind: ComputerKind;
      state: ComputerState;
      agentId: ID;
      pausedBy?: ComputerPause;
      takeover?: ComputerTakeover;
      endReason?: ComputerEndReason;
      /** Blob of the last picture. */
      lastFrame?: ID;
    };

export type MessageBlockType = MessageBlock['type'];

export interface Reaction {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface Message {
  id: ID;
  sessionId?: ID;
  conversationId: ID;
  author: { kind: 'user' } | { kind: 'agent'; agentId: ID } | { kind: 'system' };
  createdAt: ISODate;
  blocks: MessageBlock[];
  /** True while the agent is still producing this message. */
  streaming?: boolean;
  reactions?: Reaction[];
  replyToId?: ID;
  /** Files and images attached by the user, shown above the text. */
  attachments?: MessageAttachment[];
  /** Set on system messages that record a change to the conversation (shown translated). */
  notice?: ConversationNotice;
  /** M3 (L06 §2.6): lifecycle of the stored row. Absent means `complete`. */
  status?: 'streaming' | 'complete' | 'stopped' | 'failed' | 'superseded' | 'deleted';
  /** M3: the first version's id when this message is a retry (L06 §5.7). */
  versionOf?: ID;
  /** M3: `rewound` rows stay readable after a rewind (L06 §5.13). Absent means `current`. */
  branch?: 'current' | 'rewound';
  /** M10: the host of the conversation has not shown the message so far (L24b §5.25). */
  pending?: { state: 'sending' | 'waiting' | 'failed'; hostId: ID; runId: ID; code?: string };
}

/** A file or image attached to a message. */
export interface MessageAttachment {
  blobId?: ID;
  durationMs?: number;
  pageCount?: number;
  flags?: UploadFlags;
  name: string;
  sizeBytes: number;
  mime: string;
  /** Previewable source for images: an object URL (pasted, dropped) or a data URI (mocks). */
  url?: string;
  /** Natural size of an image, when known (lays the thumbnail out before it loads). */
  width?: number;
  height?: number;
}

/** A change to a conversation recorded in the transcript as a quiet system line. */
export type ConversationNotice =
  | { kind: 'agent-joined'; agentId: ID }
  /** M3: a run notice of L06 §3.4 (handoff, cleared, budget hold…), translated from `key`. */
  | {
      kind: 'run';
      key: string;
      compactionId?: Id<'cmp'>;
      params?: Record<string, string | number>;
    };

export interface SlashCommand {
  id: ID;
  name: string;
  description: string;
}

/** State of the composer controls for a conversation. */
export interface ComposerSettings {
  modelId: ID;
  effort: ReasoningEffort;
  permissionMode: PermissionMode;
}
