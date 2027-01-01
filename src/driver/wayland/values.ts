import * as z from 'zod';

/** `['u', 3]`: a value and its type, as the library writes a variant. */
export type Variant = [signature: string, value: unknown];
export const options = (entries: Readonly<Record<string, Variant>>): unknown[] =>
  Object.entries(entries);

interface Node {
  type: string;
  child: Node[];
}
const NodeSchema: z.ZodType<Node> = z.lazy(() =>
  z.object({ type: z.string().length(1), child: z.array(NodeSchema).max(32) }),
);
/** A variant as the library reads it: the tree of its type, and the value in a list. */
const VariantSchema = z.tuple([z.array(NodeSchema).length(1), z.tuple([z.unknown()])]);
const DictSchema = z.array(z.tuple([z.string().max(256), VariantSchema])).max(256);

const CLOSE: Readonly<Record<string, string>> = { '(': ')', '{': '}' };
const written = ({ type, child }: Node): string =>
  type + child.map(written).join('') + (CLOSE[type] ?? '');

/** The values of an `a{sv}` with their types. A type of the wrong kind is no value. */
export interface Dict {
  /** Undefined when it is absent. Throws when it is there with another type or another shape. */
  read<T>(name: string, signature: string, schema: z.ZodType<T>): T | undefined;
}

export function readVariant(raw: unknown): { signature: string; value: unknown } {
  const [nodes, [value]] = VariantSchema.parse(raw);
  return { signature: nodes.map(written).join(''), value };
}

export function readDict(raw: unknown): Dict {
  const entries = new Map(DictSchema.parse(raw).map(([name, v]) => [name, readVariant(v)]));
  return {
    read(name, signature, schema) {
      const found = entries.get(name);
      if (!found) return undefined;
      if (found.signature !== signature) throw new Error('type');
      return schema.parse(found.value);
    },
  };
}
