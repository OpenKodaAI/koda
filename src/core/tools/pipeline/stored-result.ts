import type { Db } from '../../db';
import type { RandomSource } from '../../kernel';
import { envelopeId, wrapUntrusted } from '../envelope/envelope';
import type { Registry } from '../registry/registry';
import { DEFAULT_MAX_RESULT_TOKENS } from '../registry/spec';
import type { ResultStore } from '../result-store/result-store';
import { headTail, overBudget } from '../truncate/truncate';
import { readCall, type CallRow } from './calls';

// Each edge covers the largest budget (32,000 × 3.5 characters) even at four bytes per
// character. The omitted middle can be tens of MiB and never has to enter memory.
const EDGE_BYTES = 512 * 1024;

interface StoredText {
  text: string;
  totalBytes?: number;
}

interface StoredDeps {
  registry: Registry;
  results: ResultStore;
}

async function blobText(results: ResultStore, row: CallRow): Promise<StoredText | undefined> {
  if (row.result_blob === null) return undefined;
  try {
    const head = await results.page(row.step_id, 0, EDGE_BYTES);
    if (head.totalBytes === 0) return undefined;
    if (head.nextOffset === null) return head;
    const offset = Math.max(head.nextOffset, head.totalBytes - EDGE_BYTES);
    const tail = await results.page(row.step_id, offset, head.totalBytes - offset);
    if (tail.totalBytes !== head.totalBytes || tail.nextOffset !== null) return undefined;
    return { text: head.text + tail.text, totalBytes: head.totalBytes };
  } catch {
    // A pruned or unreadable blob leaves only the preview.
    return undefined;
  }
}

/** Replay a finished call without entering its executor (adv-m3 tools #15). */
export async function storedModelResult(
  deps: StoredDeps & { random: RandomSource },
  row: CallRow,
): Promise<string> {
  const stored = (await blobText(deps.results, row)) ?? { text: row.result_preview ?? '' };
  return shapeStored(deps, row, stored, () => envelopeId(deps.random));
}

/** L07 §2. An absent blob uses history's explicit preview marker, never a silent prefix. */
export async function recoverModelResult(
  deps: StoredDeps & { db: Db },
  stepId: string,
  envelope: string,
): Promise<string | undefined> {
  const row = readCall(deps.db, stepId);
  if (!row) return undefined;
  const stored = await blobText(deps.results, row);
  return stored === undefined ? undefined : shapeStored(deps, row, stored, () => envelope);
}

function shapeStored(deps: StoredDeps, row: CallRow, stored: StoredText, id: () => string): string {
  const spec = deps.registry.spec(row.tool_name);
  const maxTokens = spec?.maxResultTokens ?? DEFAULT_MAX_RESULT_TOKENS;
  let model = stored.text;
  if (overBudget(stored.text, maxTokens)) {
    model = headTail(stored.text, maxTokens, row.result_blob ?? 'none', stored.totalBytes);
  }
  if (row.untrusted === 1) {
    const nativeForge = spec?.origin === 'native' && spec.group === 'forge';
    model = wrapUntrusted(model, {
      id: id(),
      source:
        (!nativeForge && row.integration_account_id) || row.tool_name.startsWith('mcp__')
          ? 'mcp'
          : row.tool_name,
      origin: row.target,
    });
  }
  return model;
}
