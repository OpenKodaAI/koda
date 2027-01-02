import { expect, it, vi } from 'vitest';
import overrides from '../../../../../../resources/models.overrides.json';
import { HEARING_BRANDS, SPEAKING_BRANDS } from './brands';

type Catalogue = Record<string, { models: Record<string, { type?: string; status?: string }> }>;
type Patch = { kind?: string; deprecated?: boolean };

/** The brands of models.dev and of Koda's own file that have a model of this kind to offer. */
async function brandsWith(kind: string) {
  const fs = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
  const zlib = await vi.importActual<{ gunzipSync(b: Uint8Array): { toString(): string } }>(
    'node:zlib',
  );
  const snapshot = JSON.parse(
    zlib.gunzipSync(fs.readFileSync('resources/catalogue.json.gz')).toString(),
  ) as Catalogue;
  const found = Object.entries(snapshot)
    .filter(([, { models }]) => Object.values(models).some((m) => m.type === kind))
    .map(([brand]) => brand);
  for (const [key, patch] of Object.entries(overrides.models as Record<string, Patch>))
    if (patch.kind === kind && !patch.deprecated) found.push(key.split('/')[0] ?? '');
  return found;
}

it.each([
  ['transcription', HEARING_BRANDS],
  ['speech', SPEAKING_BRANDS],
] as const)(
  'L14 §5.5: names only brands whose models do %s in the catalogue',
  async (kind, brands) => {
    const found = await brandsWith(kind);
    for (const brand of brands) expect(found).toContain(brand.toLowerCase());
  },
);
