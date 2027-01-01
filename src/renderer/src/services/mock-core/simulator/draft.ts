import type { MessageEntity } from '@koda/contracts/entities/message';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { SessionEventType } from '@koda/contracts/entities/session-events';
import type { RunView } from '@koda/contracts/entities/session';
import type { KodaErrorData } from '@koda/contracts/errors';
import { fail } from '../kernel';
import type { Question } from './questions';
import type { ConversationLog, MockSessions } from './sessions';

type WorkBlock = Extract<MessageBlockEntity, { type: 'work' }>;
type WorkRow = WorkBlock['calls'][number];
type Emit = (type: SessionEventType, payload: object) => void;

/**
 * The agent message a scripted run writes (L06 §5.2): its blocks, the open text block that
 * receives deltas and the work block of tool rows, mirrored into the stored message that
 * `messages.list` reads. Each change emits the block event the Core would.
 */
export class MessageDraft {
  private message: MessageEntity | undefined;
  private readonly blocks: MessageBlockEntity[] = [];
  private textIndex: number | undefined;
  private text = '';
  private workIndex: number | undefined;
  private pending:
    { requestId: string; kind: 'ask_user' | 'request_decision' | 'elicitation' } | undefined;

  constructor(
    private readonly sessions: MockSessions,
    private readonly log: ConversationLog,
    private readonly emit: Emit,
  ) {}

  get id(): MessageEntity['id'] | undefined {
    return this.message?.id;
  }

  open(run: RunView): void {
    const old = run.retryOfRunId
      ? this.log.messages.findLast(
          (row) =>
            row.runId === run.retryOfRunId &&
            row.message.branch !== 'rewound' &&
            row.message.status !== 'superseded',
        )
      : undefined;
    this.message = this.sessions.addMessage(
      this.log,
      { kind: 'agent', agentId: run.agentId },
      [],
      {
        streaming: true,
        status: 'streaming',
        ...(old ? { versionOf: old.message.versionOf ?? old.message.id } : {}),
      },
      run.id,
    );
    if (old) {
      old.message = { ...old.message, status: 'superseded' };
      this.emit('message.superseded', { messageId: old.message.id, byMessageId: this.message.id });
    }
    this.sessions.touch(this.log);
  }

  /** Adds a running tool row to the work block (opened on the first call). */
  addCall(row: WorkRow): void {
    if (this.workIndex === undefined) {
      this.workIndex = this.blocks.length;
      this.blocks.push({ type: 'work', status: 'running', durationSeconds: 0, calls: [] });
    }
    const work = this.work();
    this.setBlock(
      this.workIndex,
      { ...work, calls: [...work.calls, { ...row, status: 'running' }] },
      'message.block_snapshot',
    );
  }

  /** The last tool row ends `done` or `failed`. */
  setRow(status: 'done' | 'failed', extra: Pick<WorkRow, 'actionClass' | 'frame'> = {}): void {
    if (this.workIndex === undefined) return;
    const work = this.work();
    const calls = work.calls.map((row, i) =>
      i === work.calls.length - 1 ? { ...row, ...extra, status } : row,
    );
    const seconds = Math.max(1, Math.round(calls.length * 0.7));
    this.setBlock(
      this.workIndex,
      { ...work, calls, durationSeconds: seconds },
      'message.block_snapshot',
    );
  }

  markWorkDone(): void {
    if (this.workIndex === undefined) return;
    const work = this.work();
    if (work.status === 'done') return;
    this.setBlock(this.workIndex, { ...work, status: 'done' }, 'message.block_closed');
  }

  openText(): void {
    this.markWorkDone();
    this.textIndex = this.blocks.length;
    this.text = '';
    this.setBlock(this.textIndex, { type: 'text', markdown: '' }, 'message.block_snapshot');
  }

  /** One token: a `delta` item, never persisted (L06 §3.3). */
  delta(token: string): void {
    const message = this.message;
    if (!message || this.textIndex === undefined) return;
    const offset = this.text.length;
    this.text += token;
    this.blocks[this.textIndex] = { type: 'text', markdown: this.text };
    this.sync();
    this.log.streaming.set(message.id, {
      messageId: message.id,
      blockIndex: this.textIndex,
      text: this.text,
    });
    this.sessions.publish(this.log, {
      kind: 'delta',
      messageId: message.id,
      blockIndex: this.textIndex,
      channel: 'text',
      offset,
      text: token,
      afterSeq: this.log.events.length,
    });
  }

  closeText(): void {
    if (this.textIndex === undefined) return;
    if (this.message) this.log.streaming.delete(this.message.id);
    this.setBlock(this.textIndex, { type: 'text', markdown: this.text }, 'message.block_closed');
    this.textIndex = undefined;
  }

  addBlock(block: MessageBlockEntity): void {
    this.setBlock(this.blocks.length, block, 'message.block_closed');
  }

  /** Writes a block that changes while the message goes on. The answer is its place. */
  putBlock(index: number | undefined, block: MessageBlockEntity): number {
    const at = index ?? this.blocks.length;
    this.setBlock(at, block, 'message.block_snapshot');
    return at;
  }

  get waitingForInput(): boolean {
    return this.pending !== undefined;
  }

  ask(card: Question): void {
    this.pending = {
      requestId: card.id,
      kind: card.id.startsWith('eli_')
        ? 'elicitation'
        : card.type === 'form'
          ? 'ask_user'
          : 'request_decision',
    };
    this.emit('input.requested', this.pending);
    this.addBlock(card);
  }

  // Keep the draft in sync with the transcript so later deltas cannot undo an answer.
  answer(index: number, block: Question, expired = false): void {
    if (this.pending?.requestId !== block.id) fail('tool.input_not_pending', block.id);
    this.blocks[index] = block;
    this.emit(expired ? 'input.expired' : 'input.answered', this.pending);
    this.pending = undefined;
  }

  /** A stop ends the question too, and its card says that nobody answered (L06 §5.11.1). */
  cancelQuestion(now: string): void {
    const id = this.pending?.requestId;
    this.pending = undefined;
    this.blocks.forEach((block, index) => {
      if ((block.type !== 'form' && block.type !== 'decision') || block.id !== id) return;
      const closed = { ...block, closedReason: 'cancelled' as const, expiresAt: now };
      this.setBlock(index, closed, 'message.block_snapshot');
    });
  }

  /** The reason in the last block of the answer, as the Core writes it (L06 §5.11). */
  fail({ code, message }: KodaErrorData, run: RunView): void {
    if (!this.message) this.open(run);
    this.closeText();
    this.addBlock({
      ...{ type: 'error', title: '', detail: '', retryable: true },
      ...{ code, message },
    });
    this.complete('failed');
  }

  complete(status: 'complete' | 'stopped' | 'failed'): void {
    const message = this.message;
    if (!message) return;
    this.closeText();
    this.log.streaming.delete(message.id);
    this.emit('message.completed', { messageId: message.id, status });
    const { streaming: _streaming, ...rest } = message;
    this.message = { ...rest, blocks: this.blocks, status };
    this.sync();
    this.sessions.touch(this.log);
  }

  /** The last text block, for the conversation preview. */
  lastText(): string {
    const last = [...this.blocks].reverse().find((block) => block.type === 'text');
    return last?.type === 'text' ? last.markdown : '';
  }

  private work(): WorkBlock {
    const block = this.workIndex === undefined ? undefined : this.blocks[this.workIndex];
    return block?.type === 'work'
      ? { ...block }
      : { type: 'work', status: 'running', durationSeconds: 0, calls: [] };
  }

  private setBlock(
    index: number,
    block: MessageBlockEntity,
    type: 'message.block_snapshot' | 'message.block_closed',
  ): void {
    this.blocks[index] = block;
    this.sync();
    if (this.message) this.emit(type, { messageId: this.message.id, index, block });
  }

  /** Mirrors the blocks into the stored message (`messages.list` reads it). */
  private sync(): void {
    const message = this.message;
    if (!message) return;
    const stored = this.log.messages.find((row) => row.message.id === message.id);
    const next = { ...message, blocks: [...this.blocks] };
    this.message = next;
    if (stored) stored.message = next;
  }
}
