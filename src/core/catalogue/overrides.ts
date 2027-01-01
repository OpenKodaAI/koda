import * as z from 'zod';
import { CatalogueKeySchema, type ModelProfile } from '@koda/contracts/entities/model';
import { ModelProfilePatchSchema, type ModelProfilePatch } from '@koda/contracts/rpc/providers';
import type { Db, WriteTx } from '../db';

/**
 * Overrides (L04 §2.4, §5.3): the Koda-maintained `resources/models.overrides.json` (verified
 * capability values, `code` tags, effort lists models.dev lacks, aliases) and the user's patches in
 * `model_overrides`. A patch sets the fields it names; nested objects (`effortMap`, `pdfLimits`,
 * `embedding`, `computerUseScreenshot`) are merged key by key, so a patch can add one level's
 * mapping without restating the others.
 */

const PatchMap = z.record(z.string().min(1).max(256), ModelProfilePatchSchema);

export const KodaOverridesSchema = z.strictObject({
  version: z.literal(1),
  /** Applied to every model of a models.dev provider, before the per-model patches. */
  providers: PatchMap.default({}),
  /**
   * Per models.dev `family` (e.g. `claude-sonnet`), on any provider that serves it, after the
   * provider patch: how a model family behaves on the wire (breakpoint caching) whoever hosts it.
   */
  families: PatchMap.default({}),
  /** Per catalogue key. */
  models: z.record(CatalogueKeySchema, ModelProfilePatchSchema).default({}),
  /** `<provider>/<alias slug>` → catalogue key (L04 §5.4 step 2 "known alias"). */
  aliases: z.record(CatalogueKeySchema, CatalogueKeySchema).default({}),
});
export type KodaOverrides = z.infer<typeof KodaOverridesSchema>;

export const NO_KODA_OVERRIDES: KodaOverrides = {
  version: 1,
  providers: {},
  families: {},
  models: {},
  aliases: {},
};

/** Parses the bundled file; an invalid file yields `undefined` (the caller logs and goes without). */
export function parseKodaOverrides(bytes: Uint8Array | undefined): KodaOverrides | undefined {
  if (bytes === undefined) return NO_KODA_OVERRIDES;
  try {
    const parsed = KodaOverridesSchema.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const NESTED = new Set(['effortMap', 'pdfLimits', 'embedding', 'computerUseScreenshot']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Applies `patch` over `target`; returns the fields the patch set (for per-field sources). */
export function applyPatch(
  target: Partial<ModelProfile>,
  patch: ModelProfilePatch | Partial<ModelProfile>,
): (keyof ModelProfile)[] {
  const touched: (keyof ModelProfile)[] = [];
  const out = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = out[key];
    out[key] =
      NESTED.has(key) && isPlainObject(value) && isPlainObject(current)
        ? { ...current, ...value }
        : value;
    touched.push(key as keyof ModelProfile);
  }
  return touched;
}

/** The user's patches (`model_overrides`, L04 §2.4). */
export interface UserOverrides {
  get(catalogueKey: string): ModelProfilePatch | undefined;
  /** An empty patch deletes the row. */
  put(tx: WriteTx, catalogueKey: string, patch: ModelProfilePatch, at: number): void;
}

export function createUserOverrides(db: Db): UserOverrides {
  const select = db.conn.prepare<[string], { patch_json: string }>(
    'SELECT patch_json FROM model_overrides WHERE catalogue_key = ?',
  );
  return {
    get(catalogueKey) {
      const row = select.get(catalogueKey);
      if (!row) return undefined;
      // A row that no longer parses (a schema change) is ignored rather than breaking profiles.
      const parsed = ModelProfilePatchSchema.safeParse(JSON.parse(row.patch_json));
      return parsed.success ? parsed.data : undefined;
    },
    put(tx, catalogueKey, patch, at) {
      if (Object.keys(patch).length === 0) {
        tx.conn.prepare('DELETE FROM model_overrides WHERE catalogue_key = ?').run(catalogueKey);
        return;
      }
      tx.conn
        .prepare(
          `INSERT INTO model_overrides (catalogue_key, patch_json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (catalogue_key) DO UPDATE SET patch_json = excluded.patch_json,
             updated_at = excluded.updated_at`,
        )
        .run(catalogueKey, JSON.stringify(patch), at);
    },
  };
}
