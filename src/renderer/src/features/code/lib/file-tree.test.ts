import { describe, expect, it } from 'vitest';
import { buildFileTree, splitPath, type FileTreeNode } from './file-tree';

/** Renders a tree as indented lines for readable assertions. */
function outline(nodes: FileTreeNode<string>[], depth = 0): string[] {
  return nodes.flatMap((node) =>
    node.kind === 'dir'
      ? [`${'  '.repeat(depth)}${node.name}/`, ...outline(node.children, depth + 1)]
      : [`${'  '.repeat(depth)}${node.name}`],
  );
}

const build = (paths: string[]) => buildFileTree(paths, (path) => path);

describe('buildFileTree', () => {
  it('groups files under folders, folders first, sorted by name', () => {
    expect(
      outline(
        build([
          'src/checkout/validators.ts',
          'README.md',
          'src/checkout/AddressForm.tsx',
          'src/i18n/en/checkout.json',
          'tests/checkout/address.e2e.ts',
        ]),
      ),
    ).toEqual([
      'src/',
      '  checkout/',
      '    AddressForm.tsx',
      '    validators.ts',
      '  i18n/en/',
      '    checkout.json',
      'tests/checkout/',
      '  address.e2e.ts',
      'README.md',
    ]);
  });

  it('compacts single-child folder chains and keeps full paths', () => {
    const [dir] = build(['a/b/c/file.ts']);
    expect(dir).toMatchObject({ kind: 'dir', name: 'a/b/c', path: 'a/b/c' });
    if (dir?.kind !== 'dir') throw new Error('expected a folder');
    expect(dir.children[0]).toMatchObject({ kind: 'file', name: 'file.ts', path: 'a/b/c/file.ts' });
  });

  it('does not compact a folder that also holds files', () => {
    expect(outline(build(['a/x.ts', 'a/b/y.ts']))).toEqual(['a/', '  b/', '    y.ts', '  x.ts']);
  });

  it('gives nested folders their full path', () => {
    const tree = build(['src/one/a.ts', 'src/two/b.ts']);
    const src = tree[0];
    if (src?.kind !== 'dir') throw new Error('expected a folder');
    expect(src.children.map((child) => child.path)).toEqual(['src/one', 'src/two']);
  });

  it('keeps the original item on each file and ignores empty paths', () => {
    const tree = buildFileTree(
      [
        { p: 'x.ts', id: 7 },
        { p: '', id: 8 },
      ],
      (item) => item.p,
    );
    expect(tree).toEqual([
      { kind: 'file', name: 'x.ts', path: 'x.ts', item: { p: 'x.ts', id: 7 } },
    ]);
  });
});

describe('splitPath', () => {
  it('separates the directory from the name', () => {
    expect(splitPath('src/checkout/validators.ts')).toEqual({
      name: 'validators.ts',
      dir: 'src/checkout',
    });
    expect(splitPath('README.md')).toEqual({ name: 'README.md', dir: '' });
  });
});
