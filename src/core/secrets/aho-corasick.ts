/**
 * Aho-Corasick multi-pattern search (L03 §5.6 layer 1): one pass over the text finds every
 * occurrence of every exact secret value, whatever the number of values.
 */

export interface PatternMatch {
  start: number;
  end: number;
  /** Index into the pattern list given to the constructor. */
  pattern: number;
}

interface Node {
  next: Map<string, number>;
  fail: number;
  /** Patterns ending here, own and inherited through failure links. */
  out: number[];
}

export class AhoCorasick {
  private readonly nodes: Node[] = [{ next: new Map(), fail: 0, out: [] }];
  private readonly lengths: number[];

  constructor(patterns: readonly string[]) {
    this.lengths = patterns.map((p) => p.length);
    patterns.forEach((pattern, index) => {
      if (pattern.length > 0) this.insert(pattern, index);
    });
    this.link();
  }

  private insert(pattern: string, index: number): void {
    let state = 0;
    for (const char of pattern) {
      const node = this.nodes[state];
      if (!node) return;
      let next = node.next.get(char);
      if (next === undefined) {
        next = this.nodes.length;
        this.nodes.push({ next: new Map(), fail: 0, out: [] });
        node.next.set(char, next);
      }
      state = next;
    }
    this.nodes[state]?.out.push(index);
  }

  private link(): void {
    const queue: number[] = [];
    for (const child of this.nodes[0]?.next.values() ?? []) queue.push(child);
    for (let head = 0; head < queue.length; head += 1) {
      const id = queue[head] ?? 0;
      const node = this.nodes[id];
      if (!node) continue;
      for (const [char, child] of node.next) {
        queue.push(child);
        let fail = node.fail;
        while (fail !== 0 && !this.nodes[fail]?.next.has(char)) fail = this.nodes[fail]?.fail ?? 0;
        const target = this.nodes[fail]?.next.get(char);
        const childNode = this.nodes[child];
        if (!childNode) continue;
        childNode.fail = target !== undefined && target !== child ? target : 0;
        childNode.out.push(...(this.nodes[childNode.fail]?.out ?? []));
      }
    }
  }

  /** Exact matches in order of end position. Presence checks only need one. */
  findAll(text: string, limit = Infinity): PatternMatch[] {
    const matches: PatternMatch[] = [];
    if (limit <= 0) return matches;
    let state = 0;
    let index = 0;
    for (const char of text) {
      while (state !== 0 && !this.nodes[state]?.next.has(char)) {
        state = this.nodes[state]?.fail ?? 0;
      }
      state = this.nodes[state]?.next.get(char) ?? 0;
      index += char.length;
      for (const pattern of this.nodes[state]?.out ?? []) {
        // Lengths are in UTF-16 units, as `index` is, so slicing stays aligned.
        matches.push({ start: index - (this.lengths[pattern] ?? 0), end: index, pattern });
        if (matches.length >= limit) return matches;
      }
    }
    return matches;
  }
}

/** Leftmost-longest, non-overlapping selection of `matches`, in text order. */
export function selectNonOverlapping<M extends { start: number; end: number }>(
  matches: readonly M[],
): M[] {
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const chosen: M[] = [];
  let cursor = 0;
  for (const match of sorted) {
    if (match.start >= cursor) {
      chosen.push(match);
      cursor = match.end;
    }
  }
  return chosen;
}
