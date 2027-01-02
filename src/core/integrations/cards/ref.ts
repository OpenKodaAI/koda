import { NAMES } from './names';
import type { Args, CardRule, Item } from './ports';
import { line, valuesAt } from './values';

const id = (value: unknown) => line(value, 513);

/** The id of an item at its service. One that is too long to keep is none. */
export function refOf(rule: CardRule, record: unknown, args: Args): string | undefined {
  const found =
    [...(rule.paths?.ref ?? []), ...NAMES.ref]
      .flatMap((path) => valuesAt(record, path))
      .map(id)[0] ?? (rule.args?.ref ?? []).flatMap((path) => valuesAt(args, path)).map(id)[0];
  return found !== undefined && found.length <= 512 ? found : undefined;
}

export function dataOf(rule: CardRule, record: unknown, args: Args): Item['data'] {
  const found: Record<string, string> = {};
  for (const [name, paths] of Object.entries(rule.data ?? {})) {
    const value = paths
      .flatMap((path) =>
        path.startsWith('args.') ? valuesAt(args, path.slice(5)) : valuesAt(record, path),
      )
      .map((one) =>
        typeof one === 'string' || one === null || one === undefined ? one : JSON.stringify(one),
      )
      .find((one): one is string => typeof one === 'string' && one !== '' && one.length <= 4_000);
    if (value !== undefined) found[name] = value;
  }
  return Object.keys(found).length ? found : undefined;
}
