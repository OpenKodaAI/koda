import type { UsageCounts, UsageEventInput } from '@koda/contracts/entities/usage';
import type { CalibrationStore } from './calibration';
import { familyOfBrand } from './calibration';
import { o200kCount } from './tokenizer';

/**
 * What L21 §5.8 asks of L07 when a call returns no usage (aborted, or completed without a report):
 * input = the count of the assembled request, output = the calibrated estimate of the streamed
 * text and reasoning. The assembler notes each step's input; the runner notes the streamed text.
 * Held in memory for the steps in flight (bounded); a step not noted cannot be estimated (`null`,
 * the ledger then writes an unknown row, L21 §5.8).
 */

export const MAX_TRACKED_STEPS = 512;

interface StepEstimate {
  /** Calibrated input count of the assembled request. */
  input: number;
  /** Streamed text and reasoning so far. */
  output: string;
}

export interface StepEstimates {
  noteInput(stepId: string, calibratedInput: number): void;
  noteOutput(stepId: string, text: string): void;
  get(stepId: string): Readonly<StepEstimate> | undefined;
  /** The step closed (its ledger rows are written): its text is no longer needed (adv-m3 #32). */
  forget(stepId: string): void;
}

export function stepEstimates(max = MAX_TRACKED_STEPS): StepEstimates {
  const steps = new Map<string, StepEstimate>();
  const touch = (stepId: string): StepEstimate => {
    let entry = steps.get(stepId);
    if (!entry) {
      entry = { input: 0, output: '' };
      steps.set(stepId, entry);
      while (steps.size > max) {
        const oldest = steps.keys().next();
        if (oldest.done) break;
        steps.delete(oldest.value);
      }
    }
    return entry;
  };
  return {
    noteInput(stepId, calibratedInput) {
      touch(stepId).input = calibratedInput;
    },
    noteOutput(stepId, text) {
      touch(stepId).output += text;
    },
    get: (stepId) => steps.get(stepId),
    forget: (stepId) => void steps.delete(stepId),
  };
}

/** The `UsageEstimator` the ledger (`usage/recorder.ts`) takes (L21 §5.8). */
export function usageEstimator(deps: { steps: StepEstimates; calibration: CalibrationStore }): {
  estimate(event: UsageEventInput): UsageCounts | null;
} {
  return {
    estimate(event) {
      const stepId = event.attribution?.stepId;
      if (stepId === undefined) return null;
      const step = deps.steps.get(stepId);
      if (!step) return null;
      const ratio = deps.calibration.ratio(event.modelSlug, familyOfBrand(event.providerBrand));
      return {
        inputTokens: step.input,
        outputTokens: Math.round(o200kCount(step.output) * ratio),
      };
    },
  };
}
