/**
 * The resume policy of L06 §6.1 step 7 (setting `runs.autoResume`, `off` | `safe`): with `safe`,
 * an interrupted run is re-queued at the head only when it has no `unknown` step, it was
 * interrupted less than 6 h ago, it has been recovered after a crash at most once
 * (`recovery_count ≤ 1`) and the previous Core start was stable (it reached 60 s after `ready` or
 * shut down cleanly, L01 §5.2). Nothing is re-queued while the kill switch is engaged (the §4.1
 * invariant) or in safe mode (L01 §5.3). A run interrupted by a graceful quit (row 32) keeps
 * `recovery_count = 0`.
 */

export const AUTO_RESUME_WINDOW_MS = 6 * 60 * 60_000;

export interface ResumeCandidate {
  hasUnknownStep: boolean;
  interruptedAt: number | null;
  recoveryCount: number;
}

export interface ResumeContext {
  autoResume: 'off' | 'safe';
  killEngaged: boolean;
  safeMode: boolean;
  previousBootStable: boolean;
  now: number;
}

export function autoResumes(run: ResumeCandidate, at: ResumeContext): boolean {
  if (at.autoResume !== 'safe' || at.killEngaged || at.safeMode) return false;
  if (!at.previousBootStable || run.hasUnknownStep) return false;
  if (run.recoveryCount > 1) return false;
  if (run.interruptedAt === null || at.now - run.interruptedAt >= AUTO_RESUME_WINDOW_MS)
    return false;
  return true;
}
