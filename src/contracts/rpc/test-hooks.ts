import { oc } from '@orpc/contract';
import * as z from 'zod';
import type { ProcedureMeta } from '../procedure-meta';
import { idSchema } from '../schemas/ids';
import { OkSchema, commandInput, commandResult } from './common';

// Build the fixture schemas together so the release build can eliminate all of them.
function createTestContract() {
  const ConnectionId = idSchema('prv');

  /** `test.fakeModel.load` — errors: `rpc.invalid_input` (a script the loader refuses). */
  const fakeModelLoad = oc
    .input(commandInput({ connectionId: ConnectionId, script: z.unknown() }))
    .output(commandResult(z.object({ turns: z.number().int().min(0) })));

  /** `test.fakeModel.calls` — the requests the fake model recorded, oldest first. */
  const fakeModelCalls = oc
    .input(z.strictObject({ connectionId: ConnectionId }))
    .output(z.object({ calls: z.array(z.record(z.string(), z.unknown())).max(1_000) }));

  /** `test.crash` — kills the named process (L06 AC 40, L28 §5.6). */
  const crash = oc
    .input(commandInput({ process: z.enum(['core', 'renderer', 'driver']) }))
    .output(commandResult(OkSchema));

  return {
    test: { fakeModel: { load: fakeModelLoad, calls: fakeModelCalls }, crash },
  };
}
export const testHooksContract = /* @__PURE__ */ createTestContract();

const SINCE = '0.4';

export const testHooksMeta = {
  'test.fakeModel.load': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    maxInputBytes: 1_048_576,
  },
  'test.fakeModel.calls': { kind: 'query', access: 'local-only', since: SINCE },
  'test.crash': { kind: 'command', access: 'local-only', since: SINCE },
} as const satisfies Record<string, ProcedureMeta>;
