import * as z from 'zod';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { createdIdPath, type IntegrationCataloguePort } from '../../integrations';
import { asKodaError } from '../../kernel';
import type { VendorWrites } from '../../work/intake';

/** Tells the event intake what the integration calls of a run create (L18 §5.12, L16 §5.9). */

/** After the call itself: its result is stored a little later. */
const STORED_MS = 60_000;
/** These change an item that is there. Its later changes may be anyone's. */
const CHANGES =
  /^(?:slack|jira)?_?(?:update|edit|delete|remove|archive|unarchive|transition|move|expire|resolve|label|assign|close|merge)/i;
/** Refused before the vendor did anything. */
const REFUSED =
  /^(?:integrations|guardrail|tool|vault|secret|approval)\.|^mcp\.(?:auth_required|tool_changed)$|^rpc\.rate_limited$/;
/** Their events name an item with its repository, which the answer of a tool does not. */
const FORGES = new Set(['github', 'gitlab', 'bitbucket']);

export interface VendorToolCall {
  stepId: string;
  runId: string;
  integrationId: string;
  accountId: string;
  tool: string;
  classes: readonly ToolClass[];
  timeoutMs: number;
}

/** What a finished call says it made. Undefined: nothing. Null: something without an id. */
type Made = string | null | undefined;

export interface VendorCalls {
  run<T>(call: VendorToolCall, work: () => Promise<T>, made: (result: T) => Made): Promise<T>;
  /** `path` as the catalogue has it, in the answer of a tool. */
  createdId(call: Pick<VendorToolCall, 'integrationId' | 'tool'>, answer: unknown): string | null;
}

const TextSchema = z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1);

function parsed(answer: unknown): unknown {
  const text = TextSchema.safeParse(answer);
  if (!text.success) return answer;
  try {
    return JSON.parse(text.data[0]?.text ?? '') as unknown;
  } catch {
    return null;
  }
}

export interface VendorCallDeps {
  catalogue: Pick<IntegrationCataloguePort, 'get'>;
  /** Whether events of this app are read at all. */
  watched(integrationId: string): boolean;
  writes(): Pick<VendorWrites, 'started' | 'created' | 'failed'>;
}

export function vendorCalls(deps: VendorCallDeps): VendorCalls {
  const creates = ({ integrationId, tool, classes }: VendorToolCall) =>
    classes.some((name) => name !== 'read' && name !== 'network') &&
    !CHANGES.test(tool) &&
    deps.watched(integrationId);

  return {
    async run(call, work, made) {
      if (!creates(call)) return work();
      const { stepId, runId, integrationId, accountId, timeoutMs } = call;
      const writes = deps.writes();
      writes.started({
        stepId,
        runId,
        source: integrationId,
        accountId,
        timeoutMs: timeoutMs + STORED_MS,
      });
      try {
        const result = await work();
        const id = made(result);
        if (id === undefined) writes.failed(stepId, false);
        else writes.created(stepId, FORGES.has(integrationId) ? null : id);
        return result;
      } catch (error) {
        writes.failed(stepId, !REFUSED.test(asKodaError(error).code));
        throw error;
      }
    },
    createdId({ integrationId, tool }, answer) {
      const path = createdIdPath(deps.catalogue.get(integrationId), tool);
      if (path === undefined) return null;
      let value = parsed(answer);
      for (const key of path.split('.'))
        value = z.record(z.string(), z.unknown()).safeParse(value).data?.[key];
      return typeof value === 'string' && value !== '' ? value : null;
    },
  };
}
