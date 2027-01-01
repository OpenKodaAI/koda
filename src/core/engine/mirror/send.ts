import type { Id } from '@koda/contracts/ids';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { LinkFile } from '@koda/contracts/link/shared';
import { LinkInputSchema, type LinkInput } from '@koda/contracts/link/run-bundle';
import type { Principal } from '@koda/contracts/principal';
import type { SendInput } from '@koda/contracts/rpc/sessions';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { splitBlocks } from '../messages/append';
import { attendedRun, checkRun, type EnqueueInput } from '../queue/check-run';
import { insertRun } from '../queue/enqueue';
import type { RunProvenance } from '../queue/ports';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import { requireRun } from '../runs/rows';
import { hostFor } from './open';
import type { Mirror } from './rows';
import { moveMirrored } from './state';
import { publishPending } from './view';

/**
 * A message to a session of a host (L06 §5.17, L24b §5.25). The run and what waits for the host are
 * written together, and the message is shown from there until the log of the host has it.
 */

export interface HostMessage {
  mirror: Mirror;
  messageId: Id<'msg'>;
  author: LinkInput['author'];
  blocks: readonly MessageBlockEntity[];
  replyToId?: string | undefined;
  /** The files, once the runs that carry them exist. */
  files(runIds: readonly string[]): readonly LinkFile[];
  /** One for each run. Everything that can refuse it was decided before. */
  runs: readonly { input: EnqueueInput; checks: ReturnType<typeof checkRun> }[];
}

export const linkInput = (
  message: Pick<HostMessage, 'messageId' | 'author' | 'blocks' | 'replyToId'>,
  attachments: readonly LinkFile[],
): LinkInput =>
  LinkInputSchema.parse({
    messageId: message.messageId,
    author: message.author,
    blocks: splitBlocks(message.blocks),
    attachments,
    ...(message.replyToId ? { replyToId: message.replyToId } : {}),
  });

/** Writes the runs of a message and hands them to the host. */
export function queueOnHost(ctx: EngineCtx, tx: WriteTx, message: HostMessage): Id<'run'>[] {
  const { mirror } = message;
  const runs = hostFor(ctx, mirror.host_id, 'send');
  // The host may have closed this session already. The next link says so.
  if (runs.goingBack(mirror.id))
    throw runs.linked(mirror.host_id)
      ? new KodaError('conversation.busy')
      : new KodaError('host.offline', { params: { hostId: mirror.host_id } });
  const runIds = message.runs.map(({ input, checks }) => insertRun(ctx, tx, input, checks));
  const input = linkInput(message, message.files(runIds));
  for (const runId of runIds) {
    runs.send(tx, { runId, hostId: mirror.host_id, sessionId: mirror.id, input });
    if (!runs.linked(mirror.host_id))
      moveMirrored(ctx, tx, requireRun(tx, runId), {
        to: 'held',
        holdReason: 'offline',
        at: ctx.clock.now(),
        principal: 'system',
      });
  }
  publishPending(ctx, tx, mirror.id);
  return runIds;
}

interface PersonSend {
  mirror: Mirror;
  input: Pick<SendInput, 'conversationId' | 'text' | 'replyToId' | 'uploadIds' | 'waveforms'>;
  principal: Principal;
  agents: readonly RunAgent[];
  blocks: readonly MessageBlockEntity[];
  origin: 'send' | 'rewind';
  /** Of a retry. A new message is its sender's own work. */
  provenance?: RunProvenance;
  /** Of a message that is sent again, in place of its uploads. */
  files?: readonly LinkFile[];
}

export const uploadsOf = (input: PersonSend['input']) => {
  const peaks = new Map(input.waveforms?.map(({ uploadId, waveform }) => [uploadId, waveform]));
  return input.uploadIds.map((uploadId) => ({ uploadId, waveform: peaks.get(uploadId) }));
};

/** `sessions.send` on a mirror. A conversation on a host has one agent, so it has one run. */
export function sendOnHost(ctx: EngineCtx, tx: WriteTx, send: PersonSend) {
  const { mirror, input, principal, origin } = send;
  const messageId = ctx.ids.next('msg');
  const runs = send.agents.map((agent) => {
    const run: EnqueueInput = {
      sessionId: mirror.id,
      conversationId: input.conversationId,
      agent,
      provenance: send.provenance ?? attendedRun('user', principal),
      inputMessageId: messageId,
      inputOrigin: origin,
      mirror: { text: input.text },
    };
    return { input: run, checks: checkRun(ctx, tx, run) };
  });
  const uploads = uploadsOf(input);
  const files = ctx.mirrorFiles;
  if (uploads.length && !files) throw new KodaError('upload.not_found');
  const [runId] = queueOnHost(ctx, tx, {
    mirror,
    messageId,
    author: 'user',
    blocks: send.blocks,
    replyToId: input.replyToId,
    runs,
    files(runIds) {
      if (!send.files) return files?.hold(tx, principal, runIds, uploads) ?? [];
      files?.keep(tx, runIds, send.files);
      return send.files;
    },
  });
  if (!runId) throw new KodaError('core.internal', { detail: 'send queued no run' });
  return { messageId, runId };
}
