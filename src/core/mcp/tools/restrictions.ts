import * as z from 'zod';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import type { IndexSigning } from './projection';
import type { Observed } from './records';

// A replacement configuration cannot inherit class exemptions. Keep only restrictions.
export function retainRestrictions(
  sign: IndexSigning,
  id: string,
  before: Observed,
  after: Observed,
) {
  if (!sign.effective) return;
  const old = sign.effective('tool_definitions', before.name);
  if (
    !old ||
    old.origin !== 'mcp' ||
    old.origin_ref !== id ||
    old.definition_hash !== before.hash
  ) {
    after.enabled = false;
    return;
  }
  after.enabled = after.enabled && old.enabled === 1;
  if (typeof old.classes_override === 'string') {
    try {
      const extra = z.array(ToolClassSchema).parse(JSON.parse(old.classes_override));
      after.raised = [...new Set([...after.raised, ...extra])];
    } catch {
      after.enabled = false;
    }
  }
}
