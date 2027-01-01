/**
 * Writes THIRD_PARTY_NOTICES.txt (L29 §5.12): every piece of software of others in a package, with
 * its version, its licence and the text of it. The same lockfile gives the same bytes on the same
 * system: sorted, without a date and without a folder of this computer.
 *
 *   node --experimental-strip-types scripts/package/notices/index.ts [<file>]
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inDesktop, inHostBundle, inRelay, type Notice } from './carried.ts';
import { noticeOf, productionOf, tree } from './tree.ts';

export const NOTICES = 'THIRD_PARTY_NOTICES.txt';

const INTRO = (what: string) => `THIRD-PARTY NOTICES

${what} is made by the Koda contributors and has the MIT licence. It holds the software of others that
is listed here, each under its own licence. The list comes first, and the number leads to the text.
Software with the same text shares it.
`;
const LINE = '='.repeat(80);
const tidy = (text: string) =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const label = ({ name, version, licence }: Notice) => `${name} ${version} (${licence})`;

export function format(what: string, notices: readonly Notice[]): string {
  const byText = new Map<string, Set<string>>();
  for (const notice of notices) {
    const text = tidy(notice.text);
    byText.set(text, (byText.get(text) ?? new Set()).add(label(notice)));
  }
  const parts = [...byText]
    .map(([text, names]) => ({ text, names: [...names].sort(order) }))
    .sort((a, b) => order(a.names.join('\n'), b.names.join('\n')));
  const index = parts
    .flatMap(({ names }, i) => names.map((name) => ({ name, number: i + 1 })))
    .sort((a, b) => order(a.name, b.name));
  return [
    INTRO(what),
    ...index.map(({ name, number }) => `[${number}] ${name}`),
    ...parts.map(({ text, names }, i) =>
      ['', LINE, ...names.map((name) => `[${i + 1}] ${name}`), LINE, '', text].join('\n'),
    ),
    '',
  ].join('\n');
}

function collect(what: string, folders: readonly string[], carried: readonly Notice[]): string {
  const problems: string[] = [];
  const notices = folders.flatMap((folder) => noticeOf(folder, problems) ?? []);
  if (problems.length > 0)
    throw new Error(`These cannot go into a package:\n${problems.sort().join('\n')}`);
  return format(what, [...notices, ...carried]);
}

/** Everything in `dependencies`, and what the packages of this repository bring. */
export function desktopNotices(root: string): string {
  const folders = [root, join(root, 'packages/noise')].flatMap((from) =>
    tree(from, productionOf(from)),
  );
  return collect('Koda', [...new Set(folders)], inDesktop(root));
}

/** `folders` are the packages that the bundle holds. */
export function hostNotices(root: string, folders: readonly string[], portable: boolean): string {
  const noise = join(root, 'packages/noise');
  const all = [...folders, ...tree(noise, productionOf(noise))];
  return collect('The Koda Core for hosts', [...new Set(all)], inHostBundle(root, portable));
}

/** The relay has `ws` in it and hands out the app of the phone, which is made of the screens. */
export function relayNotices(root: string): string {
  const noise = join(root, 'packages/noise');
  const relay = join(root, 'packages/relay');
  const folders = [
    ...tree(root, importedBy(root, ['src/renderer/src', 'src/contracts'])),
    ...tree(noise, productionOf(noise)),
    ...tree(relay, productionOf(relay)),
  ];
  return collect(
    'The Koda relay, with the app for the phone',
    [...new Set(folders)],
    inRelay(root),
  );
}

/** The dependencies that a file of these folders names. */
function importedBy(root: string, folders: readonly string[]): string[] {
  const known = productionOf(root);
  const text = folders
    .flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
        .filter((path) => /\.(?:tsx?|css)$/.test(path) && !/\.test\.tsx?$/.test(path))
        .map((path) => readFileSync(join(root, folder, path), 'utf8')),
    )
    .join('\n');
  return known.filter((name) => text.includes(`'${name}'`) || text.includes(`'${name}/`));
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const root = resolve(import.meta.dirname, '../../..');
  const file = resolve(process.argv[2] ?? join(root, 'out', NOTICES));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, desktopNotices(root));
  process.stdout.write(`${file}\n`);
}
