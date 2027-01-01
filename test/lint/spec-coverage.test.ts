import { describe, expect, it } from 'vitest';
import {
  parseDocument,
  milestonePlan,
  coversMilestone,
  documentIndex,
  type SpecFile,
} from '../../scripts/spec-coverage/documents';
import { titleMatches, isTestPath } from '../../scripts/spec-coverage/titles';
import {
  classify,
  checkChecklist,
  checkRatchet,
  verification,
} from '../../scripts/spec-coverage/gate';

const file = (text: string, id = 'L24b'): SpecFile => ({ id, file: id + '-test.md', text });
const doc = (criteria: string) =>
  parseDocument(file(`## 10. Acceptance criteria\n${criteria}\n## 11. Open contract additions`));
const milestones = milestonePlan(
  '## 5. Roadmap\n| **M1 Start** | |\n| **M10 Remote** | |\n## 12. M1 fechado (2026-12-11)\n',
);
const criteria = doc('1. First\n2. `[manual]` Second\n3. Third').criteria;

describe('L28 AC 1: trace a numbered criterion to an automated test', () => {
  it('counts only numbered criteria, independently of separate manual steps and code blocks', () => {
    const result = doc(
      '1. First\n2. Next\n```\n3. Example\n```\n### 10.1 Manual checklist\n1. Real CLI',
    );
    expect(result.criteria.map((row) => row.id)).toEqual(['L24b AC 1', 'L24b AC 2']);
    expect(result.errors).toEqual([]);
  });

  it('fails on an absent heading, duplicated number or numbering gap', () => {
    expect(parseDocument(file('1. No heading')).errors).not.toEqual([]);
    expect(doc('1. A\n1. A').errors).not.toEqual([]);
    expect(doc('1. A\n3. B').errors).not.toEqual([]);
  });

  it('recognises shared titles, parameterised tests and literal fragments of template titles', () => {
    const source = [
      "it('metadata (L01 §10.10, L30 §10.24)', () => {})",
      "describe('L24b-AC1', () => {",
      "  it('outcome (L06 rows 6a, 12; AC 20, 50; L09 AC 47)', () => {})",
      "  it.each([0, 1])('L01 AC 2, 3 / AC 4 and 5 / L04 AC 6: %s', () => {})",
      '  it(`L09 AC 7: ${value}`, () => {})',
      '})',
      "test.describe('settings', () => test('range (L26 §5.1, AC 8)', () => {}))",
    ].join('\n');
    expect([...titleMatches('example.test.ts', source).keys()].sort()).toEqual([
      'L01 AC 10',
      'L01 AC 2',
      'L01 AC 3',
      'L01 AC 4',
      'L01 AC 5',
      'L04 AC 6',
      'L06 AC 20',
      'L06 AC 50',
      'L09 AC 47',
      'L09 AC 7',
      'L24b AC 1',
      'L26 AC 8',
      'L30 AC 24',
    ]);
  });

  it('ignores comments, examples, disabled tests, dynamic ids, tag maps and unrelated calls', () => {
    const source = [
      "// it('L01 AC 1', () => {})",
      'const example = "test(\'L01 AC 1\', () => {})"',
      "it.skip('L01 AC 2', () => {})",
      "describe.skip('inactive', () => test('L01 AC 3', () => {}))",
      "it.todo('L01 AC 4')",
      "test.fixme('L01 AC 5', () => {})",
      "it.skipIf(true)('L01 AC 6', () => {})",
      "it.runIf(false)('L01 AC 7', () => {})",
      "describe('L01 AC 8', () => {})",
      "check('L01 AC 9', () => {})",
      "test('L01 AC 10')",
      'it(`L01 AC ${n}: deferred to M3`, () => {})',
      "it('AC 11', () => {})",
      "it('L05 §10.1 manual check', () => {})",
      "describe('L30 §5.10', () => it('AC 22', () => {}))",
      "it('L01 AC 12: deferred to M3', () => {})",
      "it('L01 AC 13', { skip: true }, () => {})",
      "describe('L01 AC 14', { todo: true }, () => it('body', () => {}))",
      "test('L01 AC 15', { retry: 1 })",
      'it(`L01 AC 1${value}`, () => {})',
      "it.each([])('L01 AC 16', () => {})",
      "if (false) it('L01 AC 17', () => {})",
    ].join('\n');
    expect([...titleMatches('example.test.ts', source)]).toEqual([]);
  });

  it('only counts files in runnable suites', () => {
    for (const name of [
      'src/core/x/a.test.ts',
      'src/renderer/src/b.test.tsx',
      'packages/relay/src/rooms.test.ts',
      'test/contract/c.contract.ts',
      'e2e/test.spec.ts',
      'e2e/electron/d.electron.ts',
      'src/core/x/e.ssh.ts',
      'src/core/x/e.ssh-win.ts',
      'test/helpers/f.test.ts',
      'test/ssh-container/g.ssh.ts',
      'test/ssh-windows/h.ssh-win.ts',
    ])
      expect(isTestPath(name), name).toBe(true);
    for (const name of [
      'src/core/x.ts',
      'docs/d.test.ts',
      'packages/relay/node_modules/ws/a.test.ts',
      'test/old/dead.test.ts',
      'e2e/screenshots.spec.ts',
      'src/renderer/src/not-a-test.tsx',
      'test/helpers/program.ts',
      'test/ssh-container/index.ts',
    ])
      expect(isTestPath(name), name).toBe(false);
  });

  it('exposes missing ACs, retains manual work and accepts only existing, closed deferral targets', () => {
    const manual = '| M12 | L24b AC 2 | Blocking | Linux | Test the real host |';
    const entry = {
      criterion: 'L24b AC 1',
      milestone: 'M1',
      reason: 'A cross-platform alternative was chosen.',
    };
    const result = classify(criteria, new Map(), [entry], manual, milestones);
    expect(result.rows.map((row) => row.status)).toEqual(['deferred', 'manual', 'missing']);
    expect(result.errors).toEqual([]);
    for (const milestone of ['M10', 'M123']) {
      const wrong = classify(criteria, new Map(), [{ ...entry, milestone }], '', milestones);
      expect(wrong.errors).not.toEqual([]);
      expect(wrong.rows.every((row) => row.status === 'missing')).toBe(true);
    }
  });

  it('a checklist cannot excuse untagged tests or replace machine-verifiable work', () => {
    const result = classify(
      criteria,
      new Map([['L24b AC 3', ['x:12']]]),
      [],
      '| M1 | L24b AC 1 | test |',
      milestones,
    );
    expect(result.rows.map((row) => row.status)).toEqual(['missing', 'missing', 'tested']);
    expect(result.errors).not.toEqual([]);
  });

  it('rejects a bare checklist id, duplicate deferral, stale title and invented tag', () => {
    const entry = {
      criterion: 'L24b AC 1',
      milestone: 'M1',
      reason: 'Moved to the release check.',
    };
    const result = classify(
      criteria,
      new Map([['L24b AC 8', ['x:4']]]),
      [entry, entry],
      '| M1 | L24b AC 2 |',
      milestones,
    );
    expect(result.rows[1]?.status).toBe('missing');
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('duplicate deferral'),
        expect.stringContaining('missing checklist'),
        expect.stringContaining('unknown criterion'),
      ]),
    );
  });

  it('requires a separate test for the Linux half of a manual criterion', () => {
    const dual = doc('1. [manual] Host policy. Probe [linux-ci].').criteria;
    const steps = '| M12 | L24b AC 1 | Blocking | Linux | Test the host manually |';
    expect(classify(dual, new Map(), [], steps, milestones).rows[0]?.status).toBe('missing');
  });

  it('keeps L00 ownership ranges and shared documents visible without guessing an AC owner', () => {
    const overview = file('| L00 | Overview | M0 |\n| L24b | Hosts | M10 |', 'L00');
    const index = documentIndex([overview, file('')]);
    expect(index.errors).toEqual([]);
    expect(index.index.get('L24b')).toBe('M10');
    expect(documentIndex([overview]).errors).not.toEqual([]);
    expect(coversMilestone('M0–M1; row MAC M3', 'M3')).toBe(true);
    expect(coversMilestone('M0–M3', 'M2')).toBe(true);
    expect(coversMilestone('M10', 'M1')).toBe(false);
  });

  it('checks the class of each manual item across both documents', () => {
    const spec = '| M1 | Test | macOS | blocking |';
    expect(checkChecklist(spec, '| M1 | — | Blocking | macOS | Verify |')).toEqual([]);
    expect(checkChecklist(spec, '')).not.toEqual([]);
    expect(checkChecklist(spec, '| M1 | — | Label only | macOS | Verify |')).not.toEqual([]);
  });

  it('fails on a dropped AC even if total coverage goes up; tightening never permits more gaps', () => {
    const rows = classify(criteria, new Map([['L24b AC 3', ['x:12']]]), [], '', milestones).rows;
    const floor = { total: 3, named: [1], exceptions: [] };
    expect(checkRatchet(rows, { L24b: floor })).toContain('Lost named test for L24b AC 1');
    expect(checkRatchet(rows, { L24b: { ...floor, named: [3] } })).toEqual([]);
    expect(checkRatchet(rows, { L24b: { ...floor, exceptions: [2] } })).toContain(
      'New coverage gap: L24b AC 2',
    );
    expect(checkRatchet(rows, { L24b: { ...floor, total: 4 } })).toContain(
      'Criterion removed from L24b',
    );
  });
});

describe('L28 AC 22: environments and verification evidence', () => {
  it('allows runner tags and distinguishes examples from unknown tags', () => {
    for (const tag of [
      'network',
      'linux-ci',
      'windows-ci',
      'macos-ci',
      'manual',
      'ssh',
      'ssh-windows',
      'ssh-musl',
    ]) {
      expect(doc(`1. \`[${tag}]\` something`).errors, tag).toEqual([]);
    }
    expect(
      doc('1. Reads `meta[path]`, `[kN]`, `[Name]:`, `[execute]` and `[[no-update]]`.').errors,
    ).toEqual([]);
    expect(doc('1. A case `[oops]`.').errors).not.toEqual([]);
    expect(doc('1. [banana-ci] Unknown.').errors).not.toEqual([]);
  });

  it('requires the right location, evidence and result for a closed milestone', () => {
    const { markers } = doc('1. `m1-verify` this part.\n2. Another. Verify at M10.');
    expect(markers.map((m) => [m.milestone, m.line])).toEqual([
      ['M1', 2],
      ['M10', 3],
    ]);
    const record = '| m1-verify | L24b:2 | [test](test.ts) | Verified against the fixture. |';
    expect(verification(markers, record, milestones).errors).toEqual([]);
    for (const invalid of [
      '',
      record.replace('L24b:2', 'L24:2'),
      record.replace('[test](test.ts)', ''),
      record.replace('m1-', 'm2-'),
      record.replace('Verified against the fixture.', 'TBD'),
      record + '\n' + record,
    ]) {
      expect(verification(markers, invalid, milestones).errors).not.toEqual([]);
    }
  });
});
