import type { ContextUsageEntity } from '@koda/contracts/entities/context';
import type { Db } from '../../db';
import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import { checkMessage } from '../assembly/checks';
import type { ReportedCall, TokenAccounting } from '../ports';
import type { CalibrationStore } from './calibration';
import { scaleToTotal } from './categories';
import type { StepEstimates } from './step-estimates';
import { readSnapshot, writeSnapshot } from './snapshot-row';
import { bufferTokensFor, limitTokensOf, outputReserveOf } from './thresholds';
import { o200kCount } from './tokenizer';

/**
 * `TokenAccounting` (L07 §5.3): local estimates, calibration from reported usage, the snapshot
 * `contextUsage` reads (L10 `agents.live`), and the `sessions.send` size check (AC 26).
 */

export interface AccountingDeps {
  db: Db;
  clock: Clock;
  calibration: CalibrationStore;
  steps: StepEstimates;
}

export interface TokenAccountingModule extends TokenAccounting {
  /** The runner notes streamed text and reasoning of a step (L21 §5.8 output estimate). */
  noteStreamed(stepId: string, text: string): void;
  /** The step closed: its noted input and text are dropped (adv-m3 renderer #32). */
  stepClosed(stepId: string): void;
  /** Keep the assembled input; only the previous attempt's output was discarded. */
  retryStep(stepId: string, inputTokens: number): void;
}

export function createTokenAccounting(deps: AccountingDeps): TokenAccountingModule {
  let observer: ((sessionId: string) => void) | undefined;
  const { calibration } = deps;
  const ratioOf: TokenAccounting['ratio'] = (slug, family = 'other') =>
    calibration.ratio(slug, family);

  return {
    onSnapshot(fn) {
      observer = fn;
    },
    estimate: (text) => o200kCount(text),
    ratio: ratioOf,
    calibrate(slug, estimated, reported, family = 'other') {
      calibration.record(slug, family, estimated, reported);
    },
    contextUsage: (sessionId) => readSnapshot(deps.db, sessionId),
    noteStreamed: (stepId, text) => deps.steps.noteOutput(stepId, text),
    stepClosed: (stepId) => deps.steps.forget(stepId),
    retryStep(stepId, inputTokens) {
      deps.steps.forget(stepId);
      deps.steps.noteInput(stepId, inputTokens);
    },
    recordReported(call: ReportedCall): ContextUsageEntity {
      const r = call.reported;
      const total =
        (r.inputTokens ?? 0) +
        (r.cacheReadTokens ?? 0) +
        (r.cacheWrite5mTokens ?? 0) +
        (r.cacheWrite1hTokens ?? 0);
      // The estimate the report is compared with is the uncalibrated count (L07 §5.3).
      calibration.record(call.modelSlug, call.family, call.assembled.rawTokens, total);
      const categories = scaleToTotal(call.assembled.categories, total);
      const limitTokens = limitTokensOf(call.limit);
      writeSnapshot(deps, {
        sessionId: call.sessionId,
        modelId: call.modelId,
        limitTokens,
        autoCompact: call.autoCompact,
        bufferTokens: bufferTokensFor(limitTokens, outputReserveOf(call.limit)),
        categories,
        deferred: readSnapshot(deps.db, call.sessionId)?.deferred ?? [],
        source: 'provider',
        asOfSeq: call.asOfSeq,
      });
      observer?.(call.sessionId);
      const usage = readSnapshot(deps.db, call.sessionId);
      if (!usage) throw new KodaError('core.internal', { detail: 'context snapshot not written' });
      return usage;
    },
    assertMessageFits(text, limit, model) {
      const ratio = model ? calibration.ratio(model.slug, model.family) : 1;
      const tokens = Math.round(o200kCount(text) * ratio);
      checkMessage({ tokens, limitTokens: limitTokensOf(limit) });
    },
  };
}
