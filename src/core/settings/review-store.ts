import * as z from 'zod';
import { SettingEntrySchema, type SettingEntry } from '@koda/contracts/entities/settings';
import type { JsonValue, KernelMeta, WriteTx } from '../db';

/**
 * The values `settings.importLegacy` left as `review` (L30 §5.10.1), shown once on the "Settings
 * from an earlier version" card until applied or dismissed. Kept in `kernel_meta`.
 */
export const LEGACY_REVIEW_META = 'settings.legacyReview';
export const LEGACY_IMPORTED_META = 'settings.legacyImportedAt';

const ReviewSchema = z.array(SettingEntrySchema).max(256);

export function readReview(meta: KernelMeta): SettingEntry[] {
  const parsed = ReviewSchema.safeParse(meta.get(LEGACY_REVIEW_META));
  return parsed.success ? parsed.data : [];
}

export function writeReview(tx: WriteTx, meta: KernelMeta, entries: readonly SettingEntry[]): void {
  // Values come from validated JSON input (the import's blobs), so they are JSON.
  meta.set(
    tx,
    LEGACY_REVIEW_META,
    entries.map((e) => ({ key: e.key, value: e.value as JsonValue })),
  );
}

/** Removes `keys` (all when absent); returns whether anything was removed. */
export function dropFromReview(
  tx: WriteTx,
  meta: KernelMeta,
  keys: readonly string[] | undefined,
): boolean {
  const current = readReview(meta);
  const kept = keys ? current.filter((e) => !keys.includes(e.key)) : [];
  if (kept.length === current.length) return false;
  writeReview(tx, meta, kept);
  return true;
}
