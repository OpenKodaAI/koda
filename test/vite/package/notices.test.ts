import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { allowed, licenceOf } from '../../../scripts/package/notices/licences';
import { desktopNotices, format, relayNotices } from '../../../scripts/package/notices';
import { noticeOf, tree } from '../../../scripts/package/notices/tree';

const root = resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** `node_modules` with these files. */
function installed(files: Readonly<Record<string, string | object>>): string {
  const folder = mkdtempSync(join(tmpdir(), 'koda-notices-'));
  roots.push(folder);
  for (const [path, value] of Object.entries(files)) {
    const file = join(folder, 'node_modules', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return folder;
}
const about = (name: string, more: object = {}) => ({
  ...{ name, version: '1.0.0', license: 'MIT' },
  ...more,
});

describe('third-party notices (L29 §5.12)', () => {
  it('L29 §5.12: names every production dependency of Koda, the same each time', () => {
    const text = desktopNotices(root);
    expect(desktopNotices(root)).toBe(text);
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const unnamed = Object.keys(manifest.dependencies).filter(
      (name) => !text.includes(`] ${name} `),
    );
    expect(unnamed).toEqual([]);
    for (const carried of ['Electron ', 'Chromium ', 'Node.js', 'uv ', 'musl ', 'tailwindcss '])
      expect(text).toContain(`] ${carried}`);
    // The words of a licence that a package has only on its page, and of a font.
    expect(text).toContain('SIL OPEN FONT LICENSE');
    expect(text).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
    expect(text).not.toContain(root);
    expect(text).not.toMatch(/\r|[ \t]\n/);
  });

  it('L29 §5.12: the relay names what the app of the phone is made of, and no library of the Core', () => {
    const text = relayNotices(root);
    for (const name of [
      'ws',
      'react',
      'lucide-react',
      '@fontsource-variable/inter',
      '@noble/ciphers',
    ])
      expect(text).toContain(`] ${name} `);
    expect(text).not.toContain('] better-sqlite3 ');
  });

  it('R5785: the screens carry the notice of Nocthly, whose effort control they adapted', () => {
    const own = join(root, 'src/renderer/src/design-system/effort/LICENSE-nocthly.txt');
    const licence = readFileSync(own, 'utf8').trim();
    expect(licence).toContain('Copyright (c) 2026 Ryan Eloy');
    for (const text of [desktopNotices(root), relayNotices(root)]) {
      expect(text).toContain('] Nocthly, the effort control ');
      expect(text).toContain(licence);
    }
  });

  it('L29 §5.12: a licence that nobody read stops the build and is named', () => {
    const problems: string[] = [];
    const folder = installed({
      'gpl/package.json': about('gpl', { license: 'GPL-3.0-only' }),
      'gpl/LICENSE': 'the text',
      'bare/package.json': about('bare'),
      'none/package.json': about('none', { license: undefined }),
      'none/LICENSE': 'the text',
    });
    for (const name of ['gpl', 'bare', 'none'])
      expect(noticeOf(join(folder, 'node_modules', name), problems)).toBeUndefined();
    expect(problems).toEqual([
      expect.stringContaining('gpl 1.0.0: the licence "GPL-3.0-only" is not in'),
      expect.stringContaining('bare 1.0.0: no text of its licence (MIT)'),
      expect.stringContaining('none 1.0.0: the licence "" is not in'),
    ]);
  });

  it('L29 §5.12: takes the text of a README, and the packages that one brings', () => {
    const folder = installed({
      'a/package.json': about('a', {
        dependencies: { b: '1', string_decoder: '1' },
        optionalDependencies: { 'for-another-system': '1' },
      }),
      'a/README.md':
        '# a\n\n## License\n\nPermission is hereby granted by &lt;Ada&gt;.\n\n## More\n',
      'b/package.json': about('b', { dependencies: { a: '1' } }),
      'b/LICENCE.txt': 'text of b',
      // A package with the name of a module of Node.
      'string_decoder/package.json': about('string_decoder'),
      'string_decoder/LICENSE': 'text of string_decoder',
    });
    const problems: string[] = [];
    const notices = tree(folder, ['a']).map((from) => noticeOf(from, problems));
    expect(problems).toEqual([]);
    expect(notices.map((one) => one?.text.trim()).sort()).toEqual([
      'Permission is hereby granted by <Ada>.',
      'text of b',
      'text of string_decoder',
    ]);
    expect(() => tree(folder, ['c'])).toThrow('c is not installed');
  });

  it('L29 §5.12: reads what a package says about its licence', () => {
    expect(licenceOf({ name: 'x', licenses: [{ type: 'MIT' }] })).toBe('MIT');
    expect(licenceOf({ name: 'x', license: { type: 'ISC' } })).toBe('ISC');
    expect(licenceOf({ name: 'sqlite-vec-linux-x64', license: 'MIT OR Apache' })).toBe(
      'MIT OR Apache-2.0',
    );
    expect(allowed('(MIT OR GPL-3.0-or-later)')).toBe(true);
    expect(allowed('MIT AND GPL-3.0-or-later')).toBe(false);
    expect(allowed('MIT AND (GPL-2.0 OR ISC)')).toBe(true);
    for (const broken of ['', 'MIT ISC', '(MIT', 'SEE LICENSE IN x'])
      expect(allowed(broken)).toBe(false);
  });

  it('L29 §5.12: software with the same text shares it, in an order of its own', () => {
    const one = (name: string, text: string) => ({ name, version: '1', licence: 'MIT', text });
    const list = [one('b', 'same\r\n'), one('c', 'other'), one('a', ' same')];
    const text = format('Koda', list);
    expect(format('Koda', [...list].reverse())).toBe(text);
    expect(text.match(/^same$/gm)).toHaveLength(1);
    expect(text).toContain('\n[1] a 1 (MIT)\n[1] b 1 (MIT)\n[2] c 1 (MIT)\n');
  });
});
