import { describe, expect, it } from 'vitest';
import type { SpecFile } from '../../scripts/spec-coverage/documents';
import { checkReferences } from '../../scripts/spec-coverage/references';

const doc = (id: string, text: string): SpecFile => ({ id, file: id + '-fixture.md', text });
const table = (first: string, cell: string) =>
  `| ${first} | Details |\n| --- | --- |\n| \`${cell}\` | Example |`;
const registry = [
  doc('L18', '### 2.6 Domain-event catalogue\n\n' + table('Event', 'task.updated')),
  doc(
    'L26',
    [
      '### 5.1 Registry of every setting',
      table('Key', 'tasks.limit` / `.retry'),
      '**Removed keys**',
      table('Key', 'oldLimit'),
      '### 5.2 Settings sections',
      table('Key', 'notAKey'),
    ].join('\n\n'),
  ),
  doc('L01', '### 3.7 Error codes defined here\n\n' + table('Code', 'core.unavailable')),
];

function inspect(text: string) {
  return checkReferences([...registry, doc('L09', text)]);
}

describe('L28 AC 1: cross-document references', () => {
  it('rejects an unregistered event in prose or an event table', () => {
    expect(inspect('Domain event `task.updated`.')).toEqual([]);
    expect(inspect('Domain event `task.missing`.')).toEqual([
      expect.stringContaining('task.missing'),
    ]);
    const events = '### 3.4 Domain events\n\n' + table('Event', 'task.unknown');
    expect(inspect(events)).toEqual([expect.stringContaining('task.unknown')]);
    expect(inspect('Emitted: `task.updated`,\n`task.unknown { id }`.')).toEqual([
      expect.stringContaining('task.unknown'),
    ]);
  });

  it('does not confuse the L06 session log with the domain catalogue', () => {
    const session = doc('L06', '### 3.4 Event catalogue\n\n' + table('Type', 'step.finished'));
    expect(
      checkReferences([...registry, session, doc('L07', 'Emitted: `step.finished`.')]),
    ).toEqual([]);
    expect(
      checkReferences([...registry, session, doc('L07', 'Domain event `step.finished`.')]),
    ).toEqual([expect.stringContaining('step.finished')]);
  });

  it('detects a second error owner even when tables differ', () => {
    const errors = '### 6.1 Error codes defined here\n\n' + table('Code', 'core.unavailable');
    expect(inspect(errors)).toEqual([expect.stringContaining('core.unavailable')]);
  });

  it('requires an owner for a referenced error', () => {
    expect(inspect('Error code `core.unavailable`.')).toEqual([]);
    expect(inspect('Error code `core.missing`.')).toEqual([
      expect.stringContaining('core.missing'),
    ]);
    expect(inspect('| Name | Errors |\n| --- | --- |\n| `agents.get` | `core.missing` |')).toEqual([
      expect.stringContaining('core.missing'),
    ]);
  });
});

describe('L26 AC 17: registry and removed keys', () => {
  it('accepts registered, shorthand and removed keys', () => {
    expect(
      inspect('Setting `tasks.limit`, setting\n`tasks.retry` and setting `oldLimit`.'),
    ).toEqual([]);
  });

  it('rejects an unknown key in prose or the Settings keys table', () => {
    expect(inspect('Setting `notAKey`.')).toEqual([expect.stringContaining('notAKey')]);
    const keys = '### 2.5 Settings keys\n\n' + table('Key', 'tasks.other');
    expect(inspect(keys)).toEqual([expect.stringContaining('tasks.other')]);
  });
});

describe('L26 AC 21: range source', () => {
  it('accepts a registry key, fixed boundary or a declared table column on the same row', () => {
    expect(inspect('Use a range 1–3 for setting\n`tasks.limit`. Fixed range 4–6.')).toEqual([]);
    expect(inspect('| Column | Default |\n| --- | --- |\n| `max_in_flight` | range 2–4 |')).toEqual(
      [],
    );
  });

  it('rejects an unknown name, a key in a different sentence and a boundary in a different row', () => {
    for (const text of [
      'Use `arbitrary`, range 1–3.',
      'Use setting `tasks.limit`. Range 1–3.',
      '| Item | Default |\n| --- | --- |\n| A | fixed |\n| B | range 1–3 |',
    ])
      expect(inspect(text)).toEqual([expect.stringContaining('range')]);
  });
});
