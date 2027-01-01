import type { KodaErrorCode } from '@koda/contracts/errors';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { RunView } from '@koda/contracts/entities/session';
import { answers, wantCore } from '../hosts/host-core';
import type { MockHost } from '../hosts/state';
import { fail, type MockKernel } from '../kernel';
import type { MockState } from '../state';
import type { MockRuns } from './runs';
import type { ConversationLog, MockSessions } from './sessions';

/** How long a message is on its way, so that a person sees it. A copy needs twice as long. */
export const TO_HOST_MS = 250;

type RunId = RunView['id'];

/** What the person said, and the host has not shown so far. */
export interface Waiting {
  message: MessageEntity;
  runId: RunId;
  /** Why the host does not take it. It waits for an answer of the person then. */
  code?: KodaErrorCode;
  /** The host has it: the message joins the log and its run starts. A code says why not. */
  deliver(ids: { messageId: MessageEntity['id']; runId: RunId }): KodaErrorCode | undefined;
}

interface MirrorDeps {
  kernel: MockKernel;
  state: MockState;
  sessions: MockSessions;
  runs: MockRuns;
}

/**
 * Conversations on a host with a Koda of its own (L24b §5.24, §5.25). The transcript here is a
 * copy of the one there. What the person says waits until the host has taken it, and while the
 * host is away nothing in the copy moves.
 */
export class MockMirrors {
  private readonly waiting = new Map<string, Waiting[]>();
  private readonly busy = new Set<string>();

  constructor(private readonly deps: MirrorDeps) {
    deps.state.hosts.onChanged((id) => this.moved(id));
  }

  /** The host that works for the conversation, when what is here is a copy. */
  hostOf(conversationId: string): MockHost | undefined {
    return this.hostFor(this.deps.state.conversation(conversationId));
  }
  /** The same for one that is not kept yet. */
  hostFor({ hostId }: { hostId?: string | undefined }): MockHost | undefined {
    const host = hostId === undefined ? undefined : this.deps.state.hosts.rows.get(hostId);
    return host?.mode === 'remote-core' ? host : undefined;
  }

  /** What only the host can do is refused while it is away (§5.24). */
  requireLink(conversationId: string): void {
    const host = this.hostOf(conversationId);
    if (host && host.link.state !== 'online') fail('host.offline', host.id);
  }

  send(conversationId: string, message: Omit<Waiting, 'code'>): void {
    this.open(conversationId);
    this.waiting.set(conversationId, [...(this.waiting.get(conversationId) ?? []), message]);
    this.publish(conversationId);
    this.next(conversationId);
    const host = this.hostOf(conversationId);
    if (host) wantCore(this.deps.state.hosts, host);
  }

  pending(conversationId: string): MessageEntity[] {
    const { hosts } = this.deps.state;
    const { mirror } = this.deps.state.conversation(conversationId);
    // What was on its way stays readable when the copy was cut from its host.
    const host = this.hostOf(conversationId) ?? (mirror && hosts.rows.get(mirror.hostId));
    if (!host) return [];
    const way = answers(host) ? 'sending' : 'waiting';
    return (this.waiting.get(conversationId) ?? []).map(({ message, runId, code }) => ({
      ...message,
      pending: { state: code ? 'failed' : way, hostId: host.id, runId, ...(code ? { code } : {}) },
    }));
  }

  /** Takes back what the host does not have. False when it is not here. */
  remove(by: { messageId: string } | { runId: string }): boolean {
    const found = this.find(by);
    if (!found) return false;
    this.drop(found.conversationId, found.row);
    this.publish(found.conversationId);
    return true;
  }

  /** Says once more what the host did not take: a new message and a new run (§5.24). */
  retry(runId: string): RunId | undefined {
    const found = this.find({ runId });
    if (!found) return undefined;
    const { conversationId, row } = found;
    if (!row.code) return fail('message.not_retryable', runId);
    this.drop(conversationId, row);
    const { kernel } = this.deps;
    const message = { ...row.message, id: kernel.newId('msg'), createdAt: kernel.iso() };
    const again = { message, runId: kernel.newId('run'), deliver: row.deliver };
    this.send(conversationId, again);
    return again.runId;
  }

  /** "Continue" on a copy that was cut from its host (§5.16). */
  reattach(conversationId: string): ConversationLog['sessionId'] {
    const { state } = this.deps;
    const { mirror, ...conversation } = state.conversation(conversationId);
    const host = this.hostOf(conversationId);
    // Without a Koda there, this computer goes on with the conversation.
    if (!host && mirror && !state.hosts.rows.get(mirror.hostId)?.archivedAt) {
      state.putConversation(conversation);
      return this.deps.sessions.log(conversationId).sessionId;
    }
    if (!host || host.archivedAt) return fail('host.unsupported_operation', conversationId);
    this.requireLink(conversationId);
    if (mirror?.syncState === 'detached') {
      this.set(conversationId, host, 'behind');
      this.catchUp(conversationId, host);
    }
    return this.deps.sessions.log(conversationId).sessionId;
  }

  private find(by: { messageId: string } | { runId: string }) {
    for (const [conversationId, rows] of this.waiting) {
      const row = rows.find((one) =>
        'runId' in by ? one.runId === by.runId : one.message.id === by.messageId,
      );
      if (row) return { conversationId, row };
    }
    return undefined;
  }

  private drop(conversationId: string, row: Waiting): void {
    const rest = (this.waiting.get(conversationId) ?? []).filter((one) => one !== row);
    if (rest.length) this.waiting.set(conversationId, rest);
    else this.waiting.delete(conversationId);
  }

  private publish(conversationId: string): void {
    const { sessions } = this.deps;
    const log = sessions.log(conversationId);
    sessions.publish(log, {
      kind: 'session.pending',
      sessionId: log.sessionId,
      messages: this.pending(conversationId),
      hidden: [],
    });
    sessions.touch(log);
  }

  private set(conversationId: string, host: MockHost, syncState: 'live' | 'behind' | 'detached') {
    const { state } = this.deps;
    const conversation = state.conversation(conversationId);
    if (conversation.mirror?.syncState === syncState) return;
    state.putConversation({ ...conversation, mirror: { hostId: host.id, syncState } });
  }

  /** The first message makes the copy, and one after a cut makes a new copy. */
  private open(conversationId: string): void {
    const host = this.hostOf(conversationId);
    const { mirror } = this.deps.state.conversation(conversationId);
    if (!host || (mirror && mirror.syncState !== 'detached')) return;
    this.set(conversationId, host, answers(host) ? 'live' : 'behind');
  }

  /** Hands over one message after the other. */
  private next(conversationId: string): void {
    const { kernel, state } = this.deps;
    const ready = () => state.conversation(conversationId).mirror?.syncState === 'live';
    const first = () => this.waiting.get(conversationId)?.find((row) => !row.code);
    if (this.busy.has(conversationId) || !ready() || !first()) return;
    this.busy.add(conversationId);
    kernel.timers.setTimeout(() => {
      this.busy.delete(conversationId);
      const row = first();
      if (!row || !ready()) return;
      const code = row.deliver({ messageId: row.message.id, runId: row.runId });
      if (code) row.code = code;
      else this.drop(conversationId, row);
      this.publish(conversationId);
      this.next(conversationId);
    }, TO_HOST_MS);
  }

  private moved(hostId: string): void {
    const { state, sessions, runs } = this.deps;
    const host = state.hosts.rows.get(hostId);
    if (!host) return;
    for (const { id, mirror } of [...state.conversations.values()]) {
      if (mirror?.hostId !== hostId || mirror.syncState === 'detached') continue;
      if (host.archivedAt || host.mode !== 'remote-core') {
        for (const row of this.waiting.get(id) ?? []) row.code = 'host.mirror_invalid';
        this.set(id, host, 'detached');
        runs.stopAll(sessions.log(id));
      } else if (answers(host)) this.catchUp(id, host);
      else if (mirror.syncState === 'live') {
        this.set(id, host, 'behind');
        runs.rest(sessions.log(id), true);
      } else continue;
      this.publish(id);
    }
  }

  private catchUp(conversationId: string, host: MockHost): void {
    const { kernel, sessions, runs, state } = this.deps;
    if (state.conversation(conversationId).mirror?.syncState !== 'behind') return;
    kernel.timers.setTimeout(() => {
      if (!answers(host)) return;
      if (state.conversation(conversationId).mirror?.syncState !== 'behind') return;
      this.set(conversationId, host, 'live');
      runs.rest(sessions.log(conversationId), false);
      this.publish(conversationId);
      this.next(conversationId);
    }, TO_HOST_MS * 2);
  }
}
