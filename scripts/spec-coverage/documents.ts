export interface SpecFile {
  id: string;
  file: string;
  text: string;
}

interface Location {
  document: string;
  file: string;
  line: number;
}

export interface Marker extends Location {
  milestone: string;
}

export interface Criterion extends Location {
  id: string;
  number: number;
  tags: string[];
}

export interface Plan {
  known: Set<string>;
  closed: Set<string>;
}

export function milestonePlan(source: string): Plan {
  const known = new Set([...source.matchAll(/^\|\s*\*\*(M\d+)\b/gm)].map((m) => m[1] ?? ''));
  const closed = new Set<string>();
  for (const match of source.matchAll(
    /^## (?:\d+\.\s+)?(M\d+) fechado[ \t]+\(\d{4}-\d{2}-\d{2}\)\s*$/gm,
  )) {
    if (match[1] && known.has(match[1])) closed.add(match[1]);
  }
  if (known.has('M0') && /Verificado no fecho do\s+M0 em \d{4}-\d{2}-\d{2}/.test(source))
    closed.add('M0');
  return { known, closed };
}

const environments = new Set([
  'linux-ci',
  'macos-ci',
  'windows-ci',
  'network',
  'manual',
  'headless',
  'headless-e2e',
  'ssh',
  'ssh-musl',
  'ssh-windows',
  'pwa-mobile',
]);

function checkTags(text: string, row: Criterion, errors: string[]) {
  for (const match of text.matchAll(/(?<![\w[])\[([a-zA-Z][\w-]*)\](?![\](])/g)) {
    const tag = match[1];
    if (!tag) continue;
    // L05's class list and L07/L13's context placeholders are inline examples.
    if (['execute', 'Name', 'kN', 'k2'].includes(tag) && text.includes('`[' + tag + ']')) continue;
    if (!environments.has(tag)) errors.push(`${row.file}:${row.line} unknown environment [${tag}]`);
    if (!row.tags.includes(tag)) row.tags.push(tag);
  }
}

function lineMarkers(lines: string[], index: number, location: Location) {
  const content = lines[index] ?? '';
  const wrapped = /\bverify at\s*$/i.test(content) && lines[index + 1]?.trim().match(/^M\d+\b/i);
  const line = wrapped ? content.trimEnd() + ' ' + wrapped[0] : content;
  const matches = line.matchAll(/\b(?:m(\d+)-verify|verify at M(\d+))\b/gi);
  return [...matches].map((m) => ({ ...location, milestone: 'M' + (m[1] ?? m[2]) }));
}

/** Separate §10.1 manual steps from primary ACs, and never count Markdown code examples. */
export function parseDocument(source: SpecFile) {
  const { id: document, file, text } = source;
  const criteria: Criterion[] = [];
  const markers: Marker[] = [];
  const errors: string[] = [];
  let section = false;
  let heading = false;
  let fence = false;
  const lines = text.split(/\r?\n/);
  for (const [index, content] of lines.entries()) {
    const location = { document, file, line: index + 1 };
    if (/^\s*(?:```|~~~)/.test(content)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    markers.push(...lineMarkers(lines, index, location));
    if (/^##+ /.test(content)) {
      section = /^## 10\. Acceptance criteria\s*$/i.test(content);
      if (section && heading) errors.push(file + ': duplicate §10');
      heading ||= section;
      continue;
    }
    if (!section) continue;
    const match = /^(\d+)\.\s+/.exec(content);
    if (match) {
      const number = Number(match[1]);
      if (number !== criteria.length + 1) {
        errors.push(
          `${file}:${index + 1} expected criterion ${criteria.length + 1}, found ${number}`,
        );
      }
      criteria.push({ ...location, number, id: document + ' AC ' + number, tags: [] });
    }
    const criterion = criteria.at(-1);
    if (criterion) checkTags(content, criterion, errors);
  }
  if (document !== 'L00' && !criteria.length) errors.push(file + ': no criteria in §10');
  return { criteria, markers, errors };
}

export function documentIndex(files: SpecFile[]) {
  const overview = files.find((source) => source.id === 'L00')?.text ?? '';
  const index = new Map<string, string>();
  const errors: string[] = [];
  for (const match of overview.matchAll(/^\|\s*(L\d{2}[a-z]?)\s*\|[^|]+\|([^|]+)\|/gm)) {
    const id = match[1] ?? '';
    if (index.has(id)) errors.push(`Duplicate L00 §7 entry for ${id}`);
    if (files.filter((file) => file.id === id).length !== 1)
      errors.push(`Expected one file for ${id}`);
    index.set(id, match[2]?.trim() ?? '');
  }
  if (!index.has('L00')) errors.push('L00 §7 document index missing');
  for (const source of files) {
    if (!index.has(source.id)) errors.push(`${source.file} missing from L00 §7`);
  }
  return { index, errors };
}

export function coversMilestone(scope: string, milestone: string) {
  if (scope === 'all') return milestone === 'all';
  const target = Number(milestone.slice(1));
  return [...scope.matchAll(/\bM(\d+)(?:[–-]M(\d+))?\b/g)].some(
    ([, first, last]) => target >= Number(first) && target <= Number(last ?? first),
  );
}
