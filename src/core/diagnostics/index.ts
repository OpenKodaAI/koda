/** What the Core knows about itself and what may leave the computer about it (L27, L29 §5.9). */
export type * from './ports';
export { LOOP_WORST } from './ports';
export { createPerfMonitor } from './monitor';
export { createDiagnosticsService } from './service';
export { createReleaseApp } from './app';
export { createCrashReporter, type CrashReporter } from './crash';
export { createDiagnosticsExport } from './export';
export { spelledHome } from './mask';
export { createRemoval, type Removal } from './removal';
