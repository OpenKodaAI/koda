import { expect, it, vi } from 'vitest';
import { HEARING_BRANDS, SPEAKING_BRANDS } from './brands';

type Catalogue = Record<string, { models: Record<string, { type?: string }> }>;

it.each([
  ['transcription', HEARING_BRANDS],
  ['speech', SPEAKING_BRANDS],
] as const)(
  'L14 §5.5: names only brands whose models do %s in the catalogue',
  async (kind, brands) => {
    const fs = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
    const zlib = await vi.importActual<{ gunzipSync(b: Uint8Array): { toString(): string } }>(
      'node:zlib',
    );
    const snapshot = JSON.parse(
      zlib.gunzipSync(fs.readFileSync('resources/catalogue.json.gz')).toString(),
    ) as Catalogue;
    for (const brand of brands)
      expect(
        Object.values(snapshot[brand.toLowerCase()]?.models ?? {}).some((m) => m.type === kind),
      ).toBe(true);
  },
);
