import { statSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  coversMilestone,
  documentIndex,
  milestonePlan,
  parseDocument,
} from './spec-coverage/documents.ts';
import {
  baselineSchema,
  checkChecklist,
  checkRatchet,
  classify,
  verification,
  type Row,
} from './spec-coverage/gate.ts';
import { checkReferences } from './spec-coverage/references.ts';
import { isTestPath, titleMatches } from './spec-coverage/titles.ts';

const root = resolve(import.meta.dirname, '..');
const baselineFile = resolve(root, 'docs/testing/spec-coverage.json');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

function filesIn(dir: string) {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

function testTitles() {
  const titles = new Map<string, string[]>();
  for (const file of ['src', 'packages', 'test', 'e2e', 'perf']
    .flatMap(filesIn)
    .filter(isTestPath)) {
    for (const [id, hits] of titleMatches(file, read(file))) {
      titles.set(id, [...(titles.get(id) ?? []), ...hits]);
    }
  }
  return titles;
}

function counts(rows: Row[]) {
  return {
    total: rows.length,
    tested: rows.filter((row) => row.status === 'tested').length,
    manual: rows.filter((row) => row.status === 'manual').length,
    deferred: rows.filter((row) => row.status === 'deferred').length,
    missing: rows.filter((row) => row.status === 'missing').length,
  };
}

function evidenceExists(link: string) {
  if (/^https:\/\/[^/]+\//.test(link)) return true;
  const path = resolve(root, 'docs/testing', link.split('#')[0] ?? '');
  return (
    path.startsWith(root + sep) && statSync(path, { throwIfNoEntry: false })?.isFile() === true
  );
}

function report() {
  const files = filesIn('docs/spec/logic')
    .filter((file) => /\/L\d+[a-z]?-.+\.md$/.test(file))
    .map((file) => ({
      file,
      id: file.split('/').at(-1)?.split('-')[0] ?? '',
      text: read(file),
    }));
  const docs = files.map(parseDocument);
  const { index, errors } = documentIndex(files);
  const plan = milestonePlan(read('docs/plan/logic-phase.pt-BR.md'));
  const markers = verification(
    docs.flatMap((doc) => doc.markers),
    read('docs/testing/verify-log.md'),
    plan,
    evidenceExists,
  );
  const checklist = read('docs/testing/manual-checklist.md');
  const result = classify(
    docs.flatMap((doc) => doc.criteria),
    testTitles(),
    JSON.parse(read('docs/testing/ac-deferrals.json')),
    checklist,
    plan,
  );
  errors.push(
    ...docs.flatMap((doc) => doc.errors),
    ...checkReferences(files),
    ...checkChecklist(files.find((file) => file.id === 'L28')?.text ?? '', checklist),
    ...markers.errors,
    ...result.errors,
  );
  const rows = result.rows;
  const summary = [...index]
    .filter(([id]) => id !== 'L00')
    .map(([id, scope]) => {
      const items = rows.filter((row) => row.document === id);
      return {
        id,
        scope,
        ...counts(items),
        gaps: items.filter((item) => item.status === 'missing').map((item) => item.number),
      };
    });
  const milestones = [...plan.known, 'all'].map((milestone) => {
    const ids = summary.filter((doc) => coversMilestone(doc.scope, milestone)).map((doc) => doc.id);
    const items = rows.filter((row) => ids.includes(row.document));
    return {
      milestone,
      documents: ids,
      ...counts(items),
      gaps: items.filter((row) => row.status === 'missing').map((row) => row.id),
      deferrals: rows.filter((row) => row.deferral?.milestone === milestone).map((row) => row.id),
    };
  });
  for (const doc of summary) {
    if (!milestones.some((group) => group.documents.includes(doc.id))) {
      errors.push('L00 §7: no recognised milestone for ' + doc.id);
    }
  }
  return { counts: counts(rows), summary, milestones, rows, errors, markers: markers.rows };
}

type Report = ReturnType<typeof report>;

async function ratchet(data: Report, tighten: boolean) {
  const previous = baselineSchema.parse(JSON.parse(read(baselineFile)));
  data.errors.push(...checkRatchet(data.rows, previous));
  if (!tighten || data.errors.length) return;
  const next = Object.fromEntries(
    data.summary.map(({ id, total }) => {
      const items = data.rows.filter((row) => row.document === id);
      return [
        id,
        {
          total,
          named: items.filter((row) => row.status === 'tested').map((row) => row.number),
          exceptions: items
            .filter((row) => ['manual', 'deferred'].includes(row.status))
            .map((row) => row.number),
        },
      ];
    }),
  );
  const { format, resolveConfig } = await import('prettier');
  const config = await resolveConfig(baselineFile);
  writeFileSync(
    baselineFile,
    await format(JSON.stringify(next), { ...config, filepath: baselineFile }),
  );
}

function display(data: Report) {
  const { total, tested, manual, deferred, missing } = data.counts;
  process.stdout.write(
    `Named tests ${tested}/${total}. Checklist only ${manual}. Deferred ${deferred}. Missing ${missing}.\n`,
  );
  for (const row of data.summary) {
    const gap = row.gaps.length ? '  missing ' + row.gaps.join(', ') : '';
    process.stdout.write(`${row.id}  ${row.tested}/${row.total} (${row.scope})${gap}\n`);
  }
  process.stdout.write(
    'L00 §7 document groups overlap. The all group contains cross-cutting documents.\n',
  );
  for (const group of data.milestones) {
    const deferrals = group.deferrals.length ? '  deferred here ' + group.deferrals.join(', ') : '';
    process.stdout.write(
      `${group.milestone}  ${group.tested}/${group.total}  ${group.documents.join(', ')}${deferrals}\n`,
    );
  }
  for (const marker of data.markers) {
    process.stdout.write(
      `${marker.milestone} ${marker.document}:${marker.line} ${marker.result ?? 'not recorded'}\n`,
    );
  }
  for (const error of data.errors) console.error(error);
}

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    report: { type: 'boolean' },
    json: { type: 'boolean' },
    ratchet: { type: 'boolean' },
    tighten: { type: 'boolean' },
  },
});
if ([values.report, values.ratchet, values.tighten].filter(Boolean).length > 1) {
  throw new Error('Choose one of --report, --ratchet or --tighten.');
}
const data = report();
if (!values.report) await ratchet(data, !!values.tighten);
if (!values.report && !values.ratchet && !values.tighten) {
  if (data.counts.missing)
    data.errors.push(`${data.counts.missing} criteria need a named test or a valid exception.`);
  const open = data.markers.filter((marker) => !marker.result);
  if (open.length) data.errors.push(`${open.length} markers still need a verification log entry.`);
}
if (values.json) process.stdout.write(JSON.stringify(data, null, 2) + '\n');
else display(data);
if (!values.report && data.errors.length) process.exitCode = 1;
