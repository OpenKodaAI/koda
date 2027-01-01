/** The packages of a production tree, read from what the lockfile installed. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import { locate } from '../../host-bundle/trace.ts';
import { textFile, type Notice } from './carried.ts';
import { allowed, entryOf, licenceOf } from './licences.ts';
import { HOLDS_MORE, WITHOUT_TEXT } from './texts.ts';

const Names = z.record(z.string(), z.string()).optional();
const Package = z.object({
  name: z.string(),
  version: z.string(),
  license: z.unknown().optional(),
  licenses: z.unknown().optional(),
  dependencies: Names,
  optionalDependencies: Names,
});
const LICENCE =
  /^(?:licen[cs]e|copying|notice|third[-_]?party[-_a-z]*|copyright|ofl)(?:[-._][^/]*)?$/i;
/** A few packages have the text in their README alone. */
const IN_README = /^#+ *licen[cs]e\b[^\n]*\n([\s\S]*?)(?=^#|$(?![\s\S]))/im;
const GRANTS = /permission is hereby granted|redistribution and use/i;

const read = (from: string) =>
  Package.parse(JSON.parse(readFileSync(join(from, 'package.json'), 'utf8')));

/** Every package that `names` bring, each folder once. An optional one may be for another system. */
export function tree(from: string, names: readonly string[]): string[] {
  const seen = new Set<string>();
  const visit = (name: string, parent: string, optional: boolean) => {
    const folder = locate(name, parent);
    if (folder === undefined) {
      if (optional) return;
      throw new Error(`${name} is not installed, and ${parent} needs it`);
    }
    if (seen.has(folder)) return;
    seen.add(folder);
    const { dependencies = {}, optionalDependencies = {} } = read(folder);
    for (const next of Object.keys({ ...dependencies, ...optionalDependencies }))
      visit(next, folder, next in optionalDependencies);
  };
  for (const name of names) visit(name, from, false);
  return [...seen];
}

export const productionOf = (folder: string): string[] =>
  Object.keys(read(folder).dependencies ?? {});

/** The files with a licence at the top of the package, else what its README says. */
function ownText(folder: string): string {
  const files = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile());
  const texts = files
    .filter(({ name }) => LICENCE.test(name) && !/\.(?:js|ts|json)$/i.test(name))
    .map(({ name }) => name)
    .sort()
    .map((name) => readFileSync(join(folder, name), 'utf8').trim())
    .filter((text) => text !== '');
  if (texts.length > 0) return [...new Set(texts)].join('\n\n----\n\n');
  const readme = files.find(({ name }) => /^readme(?:\.md)?$/i.test(name));
  const said = readme && IN_README.exec(readFileSync(join(folder, readme.name), 'utf8'))?.[1];
  return said && GRANTS.test(said) ? said.replaceAll('&lt;', '<').replaceAll('&gt;', '>') : '';
}

/** Undefined with a reason in `problems`: nobody may ship such a package. */
export function noticeOf(folder: string, problems: string[]): Notice | undefined {
  const about = read(folder);
  const { name, version } = about;
  const licence = licenceOf(about);
  const label = `${name} ${version}`;
  if (!allowed(licence)) {
    problems.push(
      `${label}: the licence "${licence}" is not in scripts/package/notices/licences.ts`,
    );
    return undefined;
  }
  const own = ownText(folder);
  const known = own === '' ? entryOf(WITHOUT_TEXT, name) : undefined;
  if (own === '' && known?.licence !== licence) {
    problems.push(`${label}: no text of its licence (${licence}), see notices/texts.ts`);
    return undefined;
  }
  const more = [...(known?.files ?? []), ...(entryOf(HOLDS_MORE, name) ?? [])].map(textFile);
  return { name, version, licence, text: [own, ...more].filter(Boolean).join('\n\n----\n\n') };
}
