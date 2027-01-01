import { describe, expect, it } from 'vitest';
import { inferredProfile } from './profiles';
import type { ModelRow } from './store';
import { profileOf } from './views';

/** `profileOf` reads a stored profile (L04 §2.3); a restored archive may hold anything. */

const row = (profile_json: string): ModelRow => ({
  id: 'prv_01JF0000000000000000000001:gpt-a',
  connection_id: 'prv_01JF0000000000000000000001',
  slug: 'gpt-a',
  catalogue_key: 'openai/gpt-a',
  profile_json,
  profile_source: 'catalogue',
  enabled: 1,
  available: 1,
  price_rule_id: null,
  synced_at: 0,
});

describe('profileOf', () => {
  it('returns a valid stored profile as stored', () => {
    const profile = { ...inferredProfile({ slug: 'gpt-a' }), tools: true, tier: 'flagship' };
    expect(profileOf(row(JSON.stringify(profile)))).toEqual(profile);
  });

  it.each([
    ['not JSON', '{oops'],
    ['JSON null', 'null'],
    ['a hostile shape', JSON.stringify({ slug: 'gpt-a', efforts: ['ultra'], __proto__: { x: 1 } })],
    [
      'an out-of-range number',
      JSON.stringify({ ...inferredProfile({ slug: 'gpt-a' }), contextWindow: -1 }),
    ],
  ])('reads %s as the narrowest inferred profile instead of throwing', (_name, json) => {
    expect(profileOf(row(json))).toEqual(inferredProfile({ slug: 'gpt-a' }));
  });
});
