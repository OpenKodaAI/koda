import * as z from 'zod';
import { CodePathSchema } from '@koda/contracts/entities/code';
import { Sha256Schema } from '@koda/contracts/entities/uploads';

const schema = z.array(z.tuple([CodePathSchema, Sha256Schema])).max(5000);
type Records = z.infer<typeof schema>;

export function comparison(
  next: Records | undefined,
  prior: string | null,
  redact: (name: string) => string,
) {
  if (!next) return { basis: null };
  const records: Records = next.map(([key, digest]) => [
    redact(key).slice(0, 4096) || '[redacted]',
    digest,
  ]);
  const basis = JSON.stringify(schema.parse(records));
  if (!prior) return { basis };
  const old = schema.parse(JSON.parse(prior));
  const a = group(old),
    b = group(records);
  const names = new Set([...a.keys(), ...b.keys()]);
  return { basis, changedKeys: [...names].filter((key) => a.get(key) !== b.get(key)).sort() };
}

// Each digest is fixed width. Preserve duplicate order for multi-valued keys.
function group(records: Records) {
  const values = new Map<string, string>();
  for (const [key, digest] of records) values.set(key, (values.get(key) ?? '') + digest);
  return values;
}
