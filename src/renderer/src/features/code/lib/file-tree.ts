/** A folder or file in the changed-files tree. */
export type FileTreeNode<T> =
  | { kind: 'dir'; name: string; path: string; children: FileTreeNode<T>[] }
  | { kind: 'file'; name: string; path: string; item: T };

interface MutableDir<T> {
  dirs: Map<string, MutableDir<T>>;
  files: { name: string; path: string; item: T }[];
}

/**
 * Builds a folder tree from file paths. Folders come before files, both sorted by name, and
 * chains of single-child folders are compacted (`src/checkout` instead of `src` › `checkout`).
 */
export function buildFileTree<T>(items: T[], pathOf: (item: T) => string): FileTreeNode<T>[] {
  const root: MutableDir<T> = { dirs: new Map(), files: [] };
  for (const item of items) {
    const path = pathOf(item);
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    if (!name) continue;
    let dir = root;
    for (const part of parts) {
      let next = dir.dirs.get(part);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        dir.dirs.set(part, next);
      }
      dir = next;
    }
    dir.files.push({ name, path, item });
  }
  return toNodes(root, '');
}

function toNodes<T>(dir: MutableDir<T>, prefix: string): FileTreeNode<T>[] {
  const dirs = [...dir.dirs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, child]): FileTreeNode<T> => {
      let label = name;
      let current = child;
      // Compact a chain of folders that only contain one folder each.
      while (current.files.length === 0 && current.dirs.size === 1) {
        const [nextName, next] = [...current.dirs.entries()][0]!;
        label = `${label}/${nextName}`;
        current = next;
      }
      const path = prefix ? `${prefix}/${label}` : label;
      return { kind: 'dir', name: label, path, children: toNodes(current, path) };
    });
  const files = [...dir.files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((file): FileTreeNode<T> => ({ kind: 'file', ...file }));
  return [...dirs, ...files];
}

/** Splits a path into its file name and parent directory. */
export function splitPath(path: string): { name: string; dir: string } {
  const index = path.lastIndexOf('/');
  return index === -1
    ? { name: path, dir: '' }
    : { name: path.slice(index + 1), dir: path.slice(0, index) };
}
