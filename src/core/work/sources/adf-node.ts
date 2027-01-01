import * as z from 'zod';

/** One node of the Atlassian Document Format. Its children are checked when they are read. */

const Attributes = z.record(z.string(), z.unknown());
const NodeSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  attrs: Attributes.optional(),
  marks: z.array(z.object({ type: z.string(), attrs: Attributes.optional() })).optional(),
  content: z.array(z.unknown()).optional(),
});

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> | undefined }[];
  content?: AdfNode[];
}
export interface AdfDocument extends AdfNode {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}
export type ReadNode = z.infer<typeof NodeSchema>;

export function readNode(value: unknown): ReadNode | undefined {
  const parsed = NodeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const childrenOf = (node: ReadNode): ReadNode[] =>
  (node.content ?? []).flatMap((child) => readNode(child) ?? []);
