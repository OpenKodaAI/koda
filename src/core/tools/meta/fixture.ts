import * as z from 'zod';
import { isKnownErrorCode } from '@koda/contracts/errors';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import { defineTool, type AnyToolSpec } from '../registry/spec';

/**
 * Adapts the M3 fixture tools (`test/fixtures/tools`, data only) to `ToolSpec` for test builds
 * (M3 breakdown §2.6). Structural: the Core never imports `test/`; the test build hands the data in.
 */

export interface FixtureToolData {
  name: string;
  description: string;
  classes: readonly ToolClass[];
  inputSchema: Record<string, unknown>;
  behaviour:
    | { kind: 'echo' }
    | { kind: 'fail'; errorCode: string }
    | { kind: 'sleep'; ms: number; once?: boolean }
    | { kind: 'exit'; code: number };
}

export function specFromFixture(tool: FixtureToolData, exit: (code: number) => void): AnyToolSpec {
  const remote = tool.classes.some((c) => ['send', 'spend', 'publish', 'delete'].includes(c));
  /** Step ids already executed (`sleep` with `once`: a run-again echoes). */
  const executed = new Set<string>();
  return defineTool<Record<string, unknown>, unknown>({
    name: tool.name,
    group: 'meta',
    origin: 'native',
    description: tool.description,
    input: z.record(z.string(), z.unknown()),
    classes: tool.classes,
    taints: false,
    timeout: { defaultMs: 30_000, maxMs: 120_000 },
    maxResultTokens: 8_000,
    concurrency: tool.classes.every((c) => c === 'read') ? 'parallel' : 'serial',
    deferred: false,
    view: { kind: 'tool', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    available: () => true,
    execute(input, ctx) {
      const b = tool.behaviour;
      if (b.kind === 'echo') return Promise.resolve({ output: input });
      if (b.kind === 'fail') {
        const code = isKnownErrorCode(b.errorCode) ? b.errorCode : 'core.internal';
        return Promise.reject(new KodaError(code));
      }
      if (b.kind === 'sleep' && b.once === true && executed.has(ctx.stepId)) {
        return Promise.resolve({ output: input });
      }
      executed.add(ctx.stepId);
      if (b.kind === 'exit') {
        exit(b.code);
        return Promise.reject(new KodaError('core.internal'));
      }
      return new Promise((resolve, reject) => {
        const cancel = ctx.clock.setTimer(b.ms, () => resolve({ output: { slept: b.ms } }));
        ctx.signal.addEventListener(
          'abort',
          () => {
            cancel();
            reject(new KodaError(remote ? 'run.interrupted' : 'run.user_stopped'));
          },
          { once: true },
        );
      });
    },
  });
}
