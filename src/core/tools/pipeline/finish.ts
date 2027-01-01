import type { ToolCallState } from '@koda/contracts/entities/tool';
import type { Db, WriteTx } from '../../db';
import type { Clock, RandomSource } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import { envelopeId, wrapUntrusted } from '../envelope/envelope';
import type { ToolCallOutcome, ToolSessionLog, ToolTaint } from '../ports';
import type { ResultStore } from '../result-store/result-store';
import type { UntrustedMark } from '../registry/spec';
import { capStored, headTail, overBudget, previewOf, PREVIEW_CHARS } from '../truncate/truncate';
import { endCall, event, type CallEnd } from './calls';

/**
 * Step 7–8 of L08 §5.3 for a text the model will see: secret redaction, the 64 MB cap and the
 * blob, head/tail truncation, the untrusted envelope and the session taint, then the end row and
 * its event in one transaction.
 */

export interface FinishDeps {
  db: Db;
  clock: Clock;
  random: RandomSource;
  log: ToolSessionLog;
  redactor: SecretRedactor;
  results: ResultStore;
  taint: ToolTaint;
}

export interface Finishing {
  call: { runId: string; stepId: string; sessionId: string };
  status: ToolCallState;
  errorCode: string | null;
  text: string;
  maxTokens: number;
  selfLimited: boolean;
  untrusted: UntrustedMark | null;
  extra?: Partial<Pick<CallEnd, 'added' | 'removed' | 'exitCode' | 'viewKind'>>;
  /** The terminal session event (`tool.finished`, `tool.failed`, `tool.cancelled`). */
  event: {
    type: 'tool.finished' | 'tool.failed' | 'tool.cancelled';
    payload: Record<string, unknown>;
  };
  /** Extra writes in the same transaction. */
  alsoInTx?: (tx: WriteTx) => void;
}

const utf8 = new TextEncoder();

export async function finishCall(deps: FinishDeps, f: Finishing): Promise<ToolCallOutcome> {
  const redacted = deps.redactor.redact(f.text).text;
  const encoded = utf8.encode(redacted);
  const { bytes, lost } = capStored(encoded);
  const stored = lost > 0 ? new TextDecoder().decode(bytes) : redacted;
  const blob =
    stored.length > PREVIEW_CHARS ? await deps.results.store(f.call.stepId, bytes) : null;
  let model = stored;
  if (!f.selfLimited && overBudget(stored, f.maxTokens)) {
    model = headTail(stored, f.maxTokens, blob ?? 'none');
  }
  const truncated = model !== stored || lost > 0;
  if (f.untrusted) model = wrapUntrusted(model, { id: envelopeId(deps.random), ...f.untrusted });
  const now = deps.clock.now();
  const mark = f.untrusted;
  const extra = f.extra ?? {};
  const finish = (tx: WriteTx) => {
    endCall(
      deps.log,
      tx,
      f.call.stepId,
      {
        status: f.status,
        errorCode: f.errorCode,
        preview: previewOf(stored),
        resultBlob: blob,
        resultBytes: encoded.length,
        truncated,
        lostBytes: lost > 0 ? lost : null,
        untrusted: mark !== null,
        added: extra.added ?? null,
        removed: extra.removed ?? null,
        exitCode: extra.exitCode ?? null,
        viewKind: extra.viewKind ?? null,
      },
      now,
    );
    if (mark && !mark.ownerRecorded) {
      deps.taint.recordUntrusted(tx, {
        sessionId: f.call.sessionId,
        runId: f.call.runId,
        source: mark.source,
        origin: mark.origin,
      });
    }
    const payload =
      f.event.type === 'tool.finished'
        ? { ...f.event.payload, resultBytes: encoded.length, truncated }
        : f.event.payload;
    event(deps.log, tx, f.call, f.event.type, {
      stepId: f.call.stepId,
      runId: f.call.runId,
      ...payload,
    });
    f.alsoInTx?.(tx);
  };
  // The executor already returned. If recording the history itself rolls back the transaction,
  // retry only the terminal row and event. Never re-enter the executor or repeat a failed close.
  const record = (tx: WriteTx) => deps.log.recordResult?.(tx, f.call.stepId, model);
  let recording = false;
  try {
    deps.db.write((tx) => {
      recording = true;
      record(tx);
      recording = false;
      finish(tx);
    });
  } catch (error) {
    if (!recording) throw error;
    deps.db.write(finish);
    // A short result has no blob. Give the copy the same post-commit chance as a failed statement.
    deps.db.whenIdle(() => deps.db.write(record));
  }
  return { status: f.status, modelResult: model, errorCode: f.errorCode };
}
