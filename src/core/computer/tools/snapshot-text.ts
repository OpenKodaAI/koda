import { estimateTokens } from '../../tools';

/**
 * The ARIA snapshot of the browser as text for the model (L23 §3.2). Each node has a line of its own,
 * such as `- button "Search" [ref=e3]`. Only what stands outside the name of a node is markup, so a
 * page cannot write a reference or an attribute.
 */

export interface SnapshotNode {
  indent: number;
  role: string;
  name: string;
  ref: string | null;
  /** The line up to its attributes, and what follows them: `:`, `: value` or nothing. */
  head: string;
  rest: string;
}

const NODE = /^( *)- ('?)([a-z]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]*\])*)\2(:.*)?$/;

export function readNode(line: string): SnapshotNode | null {
  const match = NODE.exec(line);
  if (!match) return null;
  const [, spaces = '', quote = '', role = '', name, attributes = '', rest = ''] = match;
  const ref = / \[ref=((?:f\d+)?e\d+)\]/.exec(attributes)?.[1] ?? null;
  return {
    indent: spaces.length,
    role,
    name: name === undefined ? '' : unquoted(name, quote !== ''),
    ref,
    head: line.slice(0, line.length - rest.length),
    rest,
  };
}

function unquoted(name: string, inQuotes: boolean): string {
  try {
    return String(JSON.parse(inQuotes ? name.replaceAll("''", "'") : name));
  } catch {
    return name.slice(1, -1);
  }
}

export interface Shaped {
  text: string;
  /** The references of this snapshot, each with its role and its name. */
  refs: Map<string, { role: string; name: string }>;
  leftOut: number;
}

const HIDDEN = 'hidden';
const FIELD = /^(?:textbox|searchbox|combobox|spinbutton)$/;

/**
 * `prefix` marks the references of this snapshot, so that one of an older snapshot is known. Each
 * node in `hide` shows the text given there and not its value. The cut is between two nodes.
 */
export function shapeSnapshot(
  raw: string,
  options: { prefix: string; hide: ReadonlyMap<string, string>; maxTokens: number },
): Shaped {
  const refs: Shaped['refs'] = new Map();
  const lines: string[] = [];
  let tokens = 0;
  let leftOut = 0;
  let hiding = null as { indent: number; text: string } | null;
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    const node = readNode(line);
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    if (hiding && indent <= hiding.indent) hiding = null;
    const own = node?.ref ? options.hide.get(node.ref) : undefined;
    // Nobody can ask the page about a field without a reference.
    const blind = node && !node.ref && FIELD.test(node.role) ? HIDDEN : undefined;
    // What an editor or a field with a hint holds can be in lines of their own below it.
    const text: string | undefined = hiding?.text ?? own ?? blind;
    if (node && !hiding && text !== undefined) hiding = { indent, text };
    const head = node?.ref
      ? node.head.replace(
          new RegExp(`\\[ref=${node.ref}\\](?!.*\\[ref=${node.ref}\\])`),
          `[ref=${options.prefix}${node.ref}]`,
        )
      : node?.head;
    const rest = text !== undefined && (node?.rest.length ?? 0) > 1 ? `: [${text}]` : node?.rest;
    const shown = node ? `${head ?? ''}${rest ?? ''}` : line;
    tokens += estimateTokens(`${shown}\n`);
    if (leftOut > 0 || tokens > options.maxTokens) {
      if (node) leftOut += 1;
      continue;
    }
    if (node?.ref) refs.set(node.ref, { role: node.role, name: node.name });
    lines.push(shown);
  }
  if (leftOut > 0)
    lines.push(
      `[${String(leftOut)} more elements left out. Call browser_extract with the ref of a part to read it, or browser_scroll.]`,
    );
  return { text: lines.join('\n'), refs, leftOut };
}

/** The fields with a value, whose kind only the page knows. */
export function valueRefs(raw: string): string[] {
  const nodes = raw.split('\n').map(readNode);
  return nodes.flatMap((node) =>
    node?.ref && (FIELD.test(node.role) || node.role === 'generic') && node.rest ? [node.ref] : [],
  );
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Hides each node that shows a whole value of a field under another role, and each part of a value
 * that a page prints in groups.
 */
export function hideWhole(raw: string, shown: { fields: string[]; pieces: string[] }): string {
  const pieces = new Set(shown.pieces.map(oneLine).filter((text) => text !== ''));
  const values = new Set([...pieces, ...shown.fields.map(oneLine)]);
  if (values.size === 0) return raw;
  return raw
    .split('\n')
    .map((line) => {
      const node = readNode(line);
      if (!node) return line;
      const named = node.name !== '' && pieces.has(oneLine(node.name));
      const head = named ? node.head.replace(/"(?:[^"\\]|\\.)*"/, `"[${HIDDEN}]"`) : node.head;
      const text = node.rest.slice(2);
      const value = oneLine(/^".*"$/.test(text) ? unquoted(text, false) : text);
      return head + (value !== '' && values.has(value) ? `: [${HIDDEN}]` : node.rest);
    })
    .join('\n');
}
