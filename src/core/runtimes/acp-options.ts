import * as z from 'zod';

const option = z.object({ value: z.string() });
const options = z.array(option).max(2000);
const groups = z.array(z.object({ group: z.string(), options })).max(2000);

const choices = z
  .union([options, groups])
  .transform((items) =>
    items.flatMap((item) =>
      'group' in item ? item.options.map((choice) => choice.value) : [item.value],
    ),
  )
  .pipe(z.array(z.string()).max(2000));

const entry = z.object({
  id: z.string().optional(),
  type: z.string().nullish(),
  category: z.enum(['mode', 'model', 'thought_level']),
  currentValue: z.unknown().optional(),
  options: z.unknown().optional(),
});

/**
 * The selects that Koda understands, one per category and in the agent's order. A missing type is
 * a select and a null list has no choices. Other options are the agent's own, so nothing in them
 * is checked. The probe and the session must share this reading (R4066).
 */
export function acpSelects(raw: readonly unknown[] | null | undefined) {
  const found = new Map<
    string,
    { id?: string | undefined; currentValue: unknown; values: string[] }
  >();
  for (const item of raw ?? []) {
    const { data } = entry.safeParse(item);
    if (!data || (data.type ?? 'select') !== 'select' || found.has(data.category)) continue;
    const { id, currentValue } = data;
    found.set(data.category, { id, currentValue, values: choices.parse(data.options ?? []) });
  }
  return found;
}
