import type { MessageEntity } from '@koda/contracts/entities/message';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { RunView, SessionView } from '@koda/contracts/entities/session';
import type {
  SessionEventItem,
  SessionEventType,
  SessionStreamItem,
} from '@koda/contracts/entities/session-events';
import type { Message as LegacyMessage } from '@/domain';
import { messagesByConversation } from '../../../mocks/chat';
import { shellJobsByConversation } from '../../../mocks/shell-jobs';
import { sharedFileText } from '../../../mocks/shared-files';
import { fail, fixtureId, type MockKernel } from '../kernel';
import type { MockState } from '../state';
import { eventsOf } from './session-replay';

/** One stored message and its position in the conversation (L06 §2.5 `ord`). */
export interface StoredMessage {
  sessionId: SessionView['id'];
  createdSeq: number;
  runId?: RunView['id'];
  ord: number;
  message: MessageEntity;
}

/** The text of a block that is still streaming (the `live.snapshot` source, L06 §5.2). */
export interface StreamingBlock {
  messageId: MessageEntity['id'];
  blockIndex: number;
  text: string;
}

/** The event stream follows the active session. The transcript keeps closed sessions too. */
export interface ConversationLog {
  notEnforced?: string[];
  conversationId: string;
  sessionId: `ses_${string}`;
  createdAt: string;
  messages: StoredMessage[];
  events: SessionEventItem[];
  archived: Map<string, SessionEventItem[]>;
  /** Every run of the session, oldest first (`queueOrd` order). */
  runs: RunView[];
  streaming: Map<string, StreamingBlock>;
  listeners: Set<(item: SessionStreamItem) => void>;
  nextOrd: number;
  reason: SessionView['reason'];
  parents: Map<string, SessionView['id']>;
  tainted: Set<string>;
  closed: SessionView[];
}

type Author = MessageEntity['author'];

/** Fixture conversation slug of a mock Core conversation id (web fixtures, L30 §5.2). */
function fixtureSlugs(): Map<string, string> {
  const map = new Map<string, string>();
  for (const slug of Object.keys(messagesByConversation)) map.set(fixtureId('cnv', slug), slug);
  return map;
}

/**
 * Sessions, messages, events and runs of the mock Core (L06 at M3, web target only). Seeded
 * conversations load their fixture transcript on first use, under contract ids; every write
 * appends a session event and invalidates `conversation:<id>` (L06 §5.10).
 */
export class MockSessions {
  private readonly logs = new Map<string, ConversationLog>();
  private slugs: Map<string, string> | undefined;

  constructor(
    private readonly kernel: MockKernel,
    private readonly state: MockState,
  ) {}

  /** The conversation's log; `conversation.not_found` when the conversation does not exist. */
  log(conversationId: string): ConversationLog {
    const existing = this.logs.get(conversationId);
    if (existing) return existing;
    const conversation = this.state.conversation(conversationId);
    const log: ConversationLog = {
      conversationId,
      sessionId: this.kernel.newId('ses'),
      createdAt: conversation.createdAt,
      messages: [],
      events: [],
      archived: new Map(),
      runs: [],
      streaming: new Map(),
      listeners: new Set(),
      nextOrd: 1,
      reason: 'new',
      parents: new Map(),
      tainted: new Set(),
      closed: [],
    };
    this.logs.set(conversationId, log);
    if (conversation.origin === 'import') return log;
    this.append(log, 'session.opened', { reason: 'new', seed: 'empty' }, null);
    this.seedFixture(log);
    return log;
  }

  /** Every log created so far (status, live facts and approvals look across them). */
  all(): ConversationLog[] {
    return [...this.logs.values()];
  }

  /** Appends one persisted event and hands it to the conversation's subscribers. */
  append(
    log: ConversationLog,
    type: SessionEventType,
    payload: Record<string, unknown>,
    runId: RunView['id'] | null,
    sessionId = log.sessionId,
  ): SessionEventItem {
    const events = eventsOf(log, sessionId);
    if (!events) fail('session.not_found', sessionId);
    const item: SessionEventItem = {
      kind: 'event',
      sessionId,
      seq: events.length + 1,
      type,
      v: 1,
      at: this.kernel.iso(),
      runId,
      payload,
    };
    events.push(item);
    if (sessionId === log.sessionId) this.publish(log, item);
    return item;
  }

  publish(log: ConversationLog, item: SessionStreamItem): void {
    for (const listener of [...log.listeners]) listener(item);
  }

  /** Records a change of the conversation's messages or runs (L06 §5.10). */
  setEnforcement(log: ConversationLog, keys: readonly string[]) {
    const active = this.state.conversation(log.conversationId);
    if (!keys.length) {
      delete log.notEnforced;
      delete active.notEnforced;
      return;
    }
    const effective = [...new Set(keys)];
    log.notEnforced = effective;
    active.notEnforced = [...effective];
  }
  touch(log: ConversationLog): number {
    return this.kernel.change('conversations', log.conversationId);
  }

  /** Adds a message with the next `ord` and records `message.created`. */
  addMessage(
    log: ConversationLog,
    author: Author,
    blocks: MessageBlockEntity[],
    extra: Partial<MessageEntity> = {},
    runId?: RunView['id'],
    imported?: { source: MessageEntity['id']; ord: number },
  ): MessageEntity {
    const message: MessageEntity = {
      id: this.kernel.newId('msg'),
      conversationId: log.conversationId as MessageEntity['conversationId'],
      author,
      createdAt: this.kernel.iso(),
      blocks,
      ...extra,
      sessionId: log.sessionId,
    };
    const ord = imported?.ord ?? log.nextOrd;
    log.nextOrd = Math.max(log.nextOrd, ord + 1);
    log.messages.push({
      sessionId: log.sessionId,
      createdSeq: log.events.length + 1,
      ...(runId ? { runId } : {}),
      ord,
      message,
    });
    this.append(
      log,
      'message.created',
      {
        messageId: message.id,
        ...(imported ? { imported: true, copiedFromId: imported.source } : {}),
        ord,
        author,
        blocks,
        ...(message.replyToId ? { replyToId: message.replyToId } : {}),
        ...(message.notice ? { notice: message.notice } : {}),
        ...(runId ? { runId } : {}),
      },
      runId ?? null,
    );
    return message;
  }

  /** The stored message and its log; `message.not_found` when no conversation has it. */
  find(messageId: string): { log: ConversationLog; stored: StoredMessage } {
    for (const log of this.logs.values()) {
      const stored = log.messages.find((row) => row.message.id === messageId);
      if (stored) return { log, stored };
    }
    fail('message.not_found', messageId);
  }

  /**
   * The decision or form block with this request id (`dec_`, `frm_`), with its message and index;
   * undefined when no conversation has one.
   */
  findBlock(
    requestId: string,
  ):
    | { log: ConversationLog; stored: StoredMessage; index: number; block: MessageBlockEntity }
    | undefined {
    for (const log of this.logs.values()) {
      for (const stored of log.messages) {
        const index = stored.message.blocks.findIndex(
          (block) => (block.type === 'decision' || block.type === 'form') && block.id === requestId,
        );
        const block = stored.message.blocks[index];
        if (block) return { log, stored, index, block };
      }
    }
    return undefined;
  }

  /** Replaces one block of a stored message and records `message.block_updated` (L06 §3.4). */
  updateBlock(
    log: ConversationLog,
    stored: StoredMessage,
    index: number,
    block: MessageBlockEntity,
    by: string,
  ): void {
    const blocks = [...stored.message.blocks];
    blocks[index] = block;
    stored.message = { ...stored.message, blocks };
    this.append(
      log,
      'message.block_updated',
      { messageId: stored.message.id, index, block, by },
      stored.runId ?? null,
    );
    this.touch(log);
  }

  /** The run and its log; `run.not_found` when no session has it. */
  run(runId: string): { log: ConversationLog; run: RunView } {
    for (const log of this.logs.values()) {
      const run = log.runs.find((row) => row.id === runId);
      if (run) return { log, run };
    }
    fail('run.not_found', runId);
  }

  /** Writes a new version of a run (state, steps, timestamps). */
  putRun(log: ConversationLog, next: RunView): RunView {
    const stamped = { ...next, updatedAt: this.kernel.iso() };
    const index = log.runs.findIndex((row) => row.id === next.id);
    const changed = log.runs[index]?.state !== next.state;
    if (index >= 0) log.runs[index] = stamped;
    else log.runs.push(stamped);
    if (changed)
      this.state.code.invalidateActivity(
        this.state.conversations.get(log.conversationId)?.worktreeId,
      );
    return stamped;
  }

  /** Loads the conversation's fixture transcript (web fixtures) under contract ids, once. */
  private seedFixture(log: ConversationLog): void {
    this.slugs ??= fixtureSlugs();
    const slug = this.slugs.get(log.conversationId);
    if (!slug) return;
    const ids = new Map<string, MessageEntity['id']>();
    for (const legacy of messagesByConversation[slug] ?? []) {
      ids.set(legacy.id, fixtureId('msg', `${slug}:${legacy.id}`));
    }
    for (const legacy of messagesByConversation[slug] ?? []) {
      const message = {
        ...fromFixture(legacy, log.conversationId, ids, slug),
        sessionId: log.sessionId,
      };
      log.messages.push({ sessionId: log.sessionId, createdSeq: 0, ord: log.nextOrd, message });
      log.nextOrd += 1;
      this.keepFiles(message);
    }
    for (const { key, output, ...job } of shellJobsByConversation[slug] ?? []) {
      const at = (minutes: number) => new Date(this.kernel.now() - minutes * 60_000).toISOString();
      this.state.tools.seedJob(
        {
          id: fixtureId('shj', key),
          sessionId: log.sessionId,
          stepId: fixtureId('stp', key),
          command: job.command,
          cwd: job.cwd,
          status: job.ended === undefined ? 'running' : 'exited',
          exitCode: job.exitCode ?? null,
          startedAt: at(job.started),
          endedAt: job.ended === undefined ? null : at(job.ended),
          expiresAt: at(job.started - 8 * 60),
          outputBytes: new TextEncoder().encode(output).length,
        },
        output,
      );
    }
  }

  /** The bytes of the files that a fixture shows belong to its message. */
  private keepFiles(message: MessageEntity) {
    for (const block of message.blocks) {
      const text = block.type === 'file' && sharedFileText.get(block.blobId ?? '');
      if (!text || block.type !== 'file' || !block.blobId) continue;
      const { name, mime, blobId } = block;
      this.state.files.store(
        { name, mime, blobId, bytes: new TextEncoder().encode(text) },
        message.id,
      );
    }
  }
}

const URL_MAX = 2_048;
const blobUrls = new Map<string, string>();

/**
 * The fixture images are `data:` URLs longer than the contract's 2,048 characters: the mock serves
 * them as `blob:` URLs of the same bytes, so the transcript keeps its pictures.
 */
function shortUrl(url: string): string {
  // jsdom has no object URLs; nothing there renders the picture.
  if (
    url.length <= URL_MAX ||
    !url.startsWith('data:') ||
    typeof URL.createObjectURL !== 'function'
  )
    return url;
  const known = blobUrls.get(url);
  if (known) return known;
  const comma = url.indexOf(',');
  const header = url.slice(5, comma).split(';');
  const data = url.slice(comma + 1);
  const body = header.includes('base64')
    ? Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    : decodeURIComponent(data);
  const blob = URL.createObjectURL(new Blob([body], { type: header[0] || 'text/plain' }));
  blobUrls.set(url, blob);
  return blob;
}

/**
 * Fixture decisions and forms carry the ids the Core gives agent requests (`dec_`, `frm_`): a
 * block is answered with `toolInputs.answer` by its id, here and on the real Core (L06 §5.11.1).
 */
function requestIds(blocks: LegacyMessage['blocks'], slug: string): MessageBlockEntity[] {
  return blocks.map((block) => {
    if (block.type === 'decision')
      return { ...block, id: fixtureId('dec', `${slug}:${block.id}`) } as MessageBlockEntity;
    if (block.type === 'form')
      return { ...block, id: fixtureId('frm', `${slug}:${block.id}`) } as MessageBlockEntity;
    if (block.type === 'service' && block.accountId)
      return { ...block, accountId: fixtureId('acc', block.accountId) } as MessageBlockEntity;
    if (block.type === 'worker') {
      const { conversationId, ...card } = block;
      const chat = conversationId && fixtureId('cnv', conversationId);
      return {
        ...card,
        workerId: fixtureId('run', `${slug}:${block.name}`),
        ...(chat ? { conversationId: chat, workerConversationId: chat } : {}),
      } as MessageBlockEntity;
    }
    return block as MessageBlockEntity;
  });
}

function fromFixture(
  legacy: LegacyMessage,
  conversationId: string,
  ids: Map<string, MessageEntity['id']>,
  slug: string,
): MessageEntity {
  const author: Author =
    legacy.author.kind === 'agent'
      ? { kind: 'agent', agentId: fixtureId('agt', legacy.author.agentId) }
      : legacy.author;
  const replyToId = legacy.replyToId ? ids.get(legacy.replyToId) : undefined;
  return {
    id: ids.get(legacy.id) ?? fixtureId('msg', legacy.id),
    conversationId: conversationId as MessageEntity['conversationId'],
    author,
    createdAt: legacy.createdAt,
    // Fixture blocks are the view shape, which the block schema mirrors (views/chat.ts).
    blocks: requestIds(legacy.blocks, slug),
    ...(legacy.reactions ? { reactions: legacy.reactions } : {}),
    ...(replyToId ? { replyToId } : {}),
    ...(legacy.attachments
      ? {
          attachments: legacy.attachments.map((file) =>
            file.url ? { ...file, url: shortUrl(file.url) } : file,
          ),
        }
      : {}),
    ...(legacy.notice?.kind === 'agent-joined'
      ? { notice: { kind: 'agent-joined', agentId: fixtureId('agt', legacy.notice.agentId) } }
      : legacy.notice
        ? { notice: legacy.notice }
        : {}),
  };
}
