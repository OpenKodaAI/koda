import * as z from 'zod';
import type { Criterion, Marker, Plan } from './documents';

const deferrals = z.array(
  z.strictObject({
    criterion: z.string().regex(/^L\d{2}[a-z]? AC [1-9]\d*$/),
    milestone: z.string().regex(/^M\d+$/),
    reason: z.string().trim().min(1),
  }),
);

export interface Row extends Criterion {
  status: 'tested' | 'deferred' | 'manual' | 'missing';
  tests: string[];
  checklist: string[];
  deferral?: z.infer<typeof deferrals>[number];
}

function* checklistEntries(checklist: string, errors: string[]) {
  const seen = new Set<string>();
  for (const line of checklist.split(/\r?\n/)) {
    if (line.startsWith('## Evidence')) break;
    const [, item, refs, kind, platforms, steps] = line.split('|').map((x) => x.trim());
    if (!item || !/^M\d+$/.test(item)) continue;
    if (
      !refs ||
      !platforms ||
      !steps ||
      !kind ||
      !['Blocking', 'Label only', 'Automated'].includes(kind) ||
      seen.has(item)
    ) {
      errors.push(`manual-checklist.md: incomplete or duplicate item ${item}`);
      continue;
    }
    seen.add(item);
    if (refs === '—') continue;
    yield { item, refs, kind };
  }
}

function manualAssignments(checklist: string, criteria: Map<string, Criterion>, errors: string[]) {
  const assignments = new Map<string, string[]>();
  for (const { item, refs, kind } of checklistEntries(checklist, errors)) {
    for (const id of refs.split(/,\s*/)) {
      const ac = criteria.get(id);
      if (
        kind === 'Automated' ||
        !ac?.tags.some((tag) => ['manual', 'macos-ci', 'windows-ci'].includes(tag))
      ) {
        errors.push(`manual-checklist.md ${item}: unknown or untagged criterion ${id}`);
        continue;
      }
      assignments.set(id, [...(assignments.get(id) ?? []), item]);
    }
  }
  return assignments;
}

export function classify(
  criteria: Criterion[],
  titles: Map<string, string[]>,
  entries: unknown,
  checklist: string,
  milestones: Plan,
) {
  const known = new Map(criteria.map((row) => [row.id, row]));
  const errors: string[] = [];
  const manual = manualAssignments(checklist, known, errors);
  const deferred = new Map<string, z.infer<typeof deferrals>[number]>();
  const input = deferrals.safeParse(entries);
  if (!input.success)
    errors.push('ac-deferrals.json: expected criterion, milestone and reason per entry');
  for (const entry of input.data ?? []) {
    const { criterion, milestone } = entry;
    if (
      !known.has(criterion) ||
      titles.has(criterion) ||
      manual.has(criterion) ||
      deferred.has(criterion)
    ) {
      errors.push(`ac-deferrals.json: stale or duplicate deferral for ${criterion}`);
    } else if (!milestones.known.has(milestone) || !milestones.closed.has(milestone)) {
      errors.push(`ac-deferrals.json: ${criterion} needs a closed milestone, found ${milestone}`);
    } else {
      deferred.set(criterion, entry);
    }
  }
  for (const [id, tests] of titles) {
    if (!known.has(id)) errors.push(`${tests[0]} references unknown criterion ${id}`);
  }
  const rows: Row[] = criteria.map((ac) => {
    const tests = titles.get(ac.id) ?? [];
    const checklist = manual.get(ac.id) ?? [];
    if (ac.tags.includes('manual') && !checklist.length)
      errors.push(`${ac.id}: missing checklist item`);
    const deferral = deferred.get(ac.id);
    const row = { ...ac, tests, checklist };
    if (tests.length) return { ...row, status: 'tested' };
    if (checklist.length && !ac.tags.includes('linux-ci')) return { ...row, status: 'manual' };
    if (deferral) return { ...row, status: 'deferred', deferral };
    return { ...row, status: 'missing' };
  });
  return { rows, errors };
}

function verificationIndex(log: string, linkExists: (link: string) => boolean, errors: string[]) {
  const records = new Map<string, string>();
  for (const line of log.split(/\r?\n/)) {
    const cells = line.split('|').map((cell) => cell.trim());
    const [, tag, location, evidence, result] = cells;
    if (!tag || !/^m\d+-verify$/.test(tag)) continue;
    const link = evidence?.match(/^\[[^\]]+\]\(([^)]+)\)$/)?.[1];
    if (
      !location ||
      !link ||
      !linkExists(link) ||
      !result ||
      !/^(?:Verified |Not verifiable here\. ).+/i.test(result)
    ) {
      errors.push(`verify-log.md: expected location, evidence link and result for ${tag}`);
      continue;
    }
    const key = tag + ' ' + location;
    if (records.has(key)) errors.push('verify-log.md: duplicate entry for ' + key);
    records.set(key, result);
  }

  return records;
}

export function verification(
  markers: Marker[],
  log: string,
  milestones: Plan,
  linkExists: (link: string) => boolean = () => true,
) {
  const errors: string[] = [];
  const records = verificationIndex(log, linkExists, errors);
  const matched = new Set<string>();
  const rows = markers.map((marker) => {
    const location = marker.document + ':' + marker.line;
    const tag = marker.milestone.toLowerCase() + '-verify';
    const key = tag + ' ' + location;
    const result = records.get(key) ?? null;
    if (result) matched.add(key);
    if (!milestones.known.has(marker.milestone)) {
      errors.push(`${location}: unknown milestone for ${tag}`);
    } else if (!result && milestones.closed.has(marker.milestone)) {
      errors.push(`${location}: missing ${tag} evidence in verify-log.md`);
    }
    return { ...marker, result };
  });
  for (const key of records.keys()) {
    if (!matched.has(key)) errors.push('verify-log.md: stale location for ' + key);
  }
  return { rows, errors };
}

export function checkChecklist(spec: string, checklist: string) {
  const required = new Map<string, string>();
  const errors: string[] = [];
  for (const line of spec.split(/\r?\n/)) {
    if (!/^\|\s*M\d+\s*\|/.test(line)) continue;
    const cells = line.split('|').map((s) => s.trim());
    const kind = cells.at(-2);
    required.set(cells[1] ?? '', kind === '—' ? 'automated' : (kind ?? ''));
  }
  for (const line of checklist.split('## Evidence')[0]?.split(/\r?\n/) ?? []) {
    if (!/^\|\s*M\d+\s*\|/.test(line)) continue;
    const cells = line.split('|').map((s) => s.trim());
    const item = cells[1] ?? '';
    if (required.get(item) !== cells[3]?.toLowerCase().replace(' ', '-')) {
      errors.push(`manual-checklist.md: expected an item and class matching L28 §9 for ${item}`);
    }
    required.delete(item);
  }
  for (const item of required.keys())
    errors.push('manual-checklist.md: missing L28 §9 item ' + item);
  return errors;
}

export const baselineSchema = z.record(
  z.string().regex(/^L\d{2}[a-z]?$/),
  z.strictObject({
    total: z.int().positive(),
    named: z.array(z.int().positive()),
    exceptions: z.array(z.int().positive()),
  }),
);

export function checkRatchet(rows: Row[], baseline: z.infer<typeof baselineSchema>) {
  const errors: string[] = [];
  for (const row of rows) {
    const previous = baseline[row.document];
    if (previous?.named.includes(row.number) && row.status !== 'tested') {
      errors.push('Lost named test for ' + row.id);
    } else if (
      row.status === 'missing' &&
      (!previous || row.number > previous.total || previous.exceptions.includes(row.number))
    ) {
      errors.push('New coverage gap: ' + row.id);
    }
  }
  for (const [id, { total }] of Object.entries(baseline)) {
    if (rows.filter((row) => row.document === id).length < total)
      errors.push('Criterion removed from ' + id);
  }
  return errors;
}
