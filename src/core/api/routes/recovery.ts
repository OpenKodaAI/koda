import type * as z from 'zod';
import type { Principal } from '@koda/contracts/principal';
import type { V1RunsSchema } from '@koda/contracts/rpc/system';
import { notImplemented, type createTestImplementer, type Implementer } from './shared';

/**
 * Package N: `test.fakeModel.*` (L28 §5.6) over the host's fake-model hooks. A Core only gets the
 * hooks in a test build whose host injects a fake model (`CorePorts.testHooks`); otherwise the
 * procedures stay stubs.
 */
export interface FakeModelFacade {
  load(connectionId: string, script: unknown): { value: { turns: number }; changeSeq: number };
  calls(connectionId: string): { calls: Record<string, unknown>[] };
}

// --- Package V: `system.v1.listRuns` / `stopRuns` and `test.crash` ---------------------------

/**
 * Package V (L01 §3.3, §5.9; L28 §5.6): the frozen run procedures of `system.v1` over L06's run
 * table, and `test.crash`, present only in test builds.
 */
export interface RecoveryFacade {
  listRuns(
    states: readonly ('running' | 'waiting' | 'queued' | 'held')[] | undefined,
  ): z.infer<typeof V1RunsSchema>;
  stopRuns(runIds: readonly string[] | undefined, principal: Principal): { stopped: number };
  /** Test builds only: the Core dies like a killed process shortly after answering. */
  crash?(target: 'core' | 'renderer' | 'driver'): { value: { ok: true }; changeSeq: number };
}

export function v1Routes(os: Implementer, recovery: RecoveryFacade | undefined) {
  return {
    listRuns: os.system.v1.listRuns.handler(
      recovery
        ? ({ input }) => recovery.listRuns(input.states)
        : notImplemented('system.v1.listRuns'),
    ),
    stopRuns: os.system.v1.stopRuns.handler(
      recovery
        ? ({ input, context }) => recovery.stopRuns(input.runIds, context.principal)
        : notImplemented('system.v1.stopRuns'),
    ),
  };
}

export function testRoutes(
  os: ReturnType<typeof createTestImplementer>,
  fm?: FakeModelFacade,
  recovery?: RecoveryFacade,
) {
  const crash = recovery?.crash;
  return {
    test: {
      fakeModel: {
        load: os.test.fakeModel.load.handler(
          fm
            ? ({ input }) => fm.load(input.connectionId, input.script)
            : notImplemented('test.fakeModel.load'),
        ),
        calls: os.test.fakeModel.calls.handler(
          fm ? ({ input }) => fm.calls(input.connectionId) : notImplemented('test.fakeModel.calls'),
        ),
      },
      crash: os.test.crash.handler(
        crash ? ({ input }) => crash(input.process) : notImplemented('test.crash'),
      ),
    },
  };
}
