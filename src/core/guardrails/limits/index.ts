/** Limits of package A (L09 §2.5, §5.12): `setLimits` settings and per-run loop limits. */
export { createLimits, type LimitsDeps, type LimitsService } from './service';
export { LIMIT_KEYS, type LimitSettings } from './settings';
export type { LimitVerdict, LoopLimit, LoopLimits, RunLimitConfig } from './loop';
