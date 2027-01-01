import * as z from 'zod';
import { ID_PREFIXES } from '../../src/contracts/ids';

/** The smallest input that a schema accepts, for a test that walks the whole contract. */

export const someId = (prefix: string) => `${prefix}_01JF0000000000000000000000`;
const HEX = '0123456789abcdef';
const TEXTS = [
  'a',
  'main',
  ...ID_PREFIXES.map(someId),
  'https://example.com/a',
  'github',
  '01JF0000000000000000000000',
  HEX.repeat(3).slice(0, 40),
  HEX.repeat(4),
  '2026-01-01T00:00:00.000Z',
];

export function sampleInput(schema: z.core.$ZodType): unknown {
  const { def } = schema._zod as z.core.$ZodTypes['_zod'];
  const fits = (value: unknown) => z.safeParse(schema, value).success;
  switch (def.type) {
    case 'object': {
      const fields = Object.entries(def.shape).filter(([, one]) => one._zod.optin !== 'optional');
      return Object.fromEntries(fields.map(([name, one]) => [name, sampleInput(one)]));
    }
    case 'union':
      return def.options.map(sampleInput).find(fits);
    case 'array': {
      const none: unknown[] = [];
      return fits(none) ? none : [sampleInput(def.element)];
    }
    case 'enum':
      return Object.values(def.entries)[0];
    case 'literal':
      return def.values[0];
    case 'boolean':
      return false;
    case 'number':
      return [0, 1, 80].find(fits);
    case 'pipe':
      return sampleInput(def.in);
    case 'lazy':
      return sampleInput(def.getter());
    case 'nullable':
      return null;
    case 'record':
      return {};
    default:
      return TEXTS.find(fits);
  }
}
