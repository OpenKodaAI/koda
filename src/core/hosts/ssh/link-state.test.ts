import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOST_LINK_STATES, type HostLinkState } from '@koda/contracts/views/hosts';
import { describe, expect, it } from 'vitest';
import {
  BACKOFF_LAST_MS,
  BACKOFF_MS,
  backoffMs,
  hostStatusOf,
  LINK_EVENTS,
  LINK_TABLE,
  type LinkEvent,
} from './link-state';

/** The columns of the table in L24b §4.1, by the first words of their heading. */
const COLUMNS: readonly [string, LinkEvent][] = [
  ['need', 'need'],
  ['TCP/SSH ok', 'connected'],
  ['key matches', 'key-matches'],
  ['key unknown', 'key-unknown'],
  ['key mismatch', 'key-mismatch'],
  ['`hosts.trustKey`', 'trust'],
  ['auth ok', 'auth-ok'],
  ['auth rejected', 'auth-rejected'],
  ['secret missing', 'needs-user'],
  ['link lost', 'lost'],
  ['backoff timer', 'timer'],
  ['idle 10 min', 'unused'],
  ['`hosts.connect`', 'connect'],
  ['host edited', 'edited'],
  ['disconnect / archive', 'disconnect'],
];

describe('the state of a link', () => {
  it('has the transitions of the table in L24b §4.1 and no other', () => {
    const text = readFileSync(
      join(__dirname, '../../../../docs/spec/logic/L24b-remote-hosts-ssh.md'),
      'utf8',
    );
    const table = text
      .slice(text.indexOf('### 4.1 Link'), text.indexOf('### 4.2 '))
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim()),
      );
    const [heading = [], , ...rows] = table;
    const at = COLUMNS.map(([words]) => heading.findIndex((cell) => cell.startsWith(words)));
    expect(at).not.toContain(-1);
    expect(COLUMNS.map(([, event]) => event).sort()).toEqual([...LINK_EVENTS].sort());

    const read: Partial<Record<HostLinkState, Partial<Record<LinkEvent, string>>>> = {};
    for (const row of rows) {
      const state = HOST_LINK_STATES.find((name) => row[0]?.startsWith(`\`${name}\``));
      if (!state) continue;
      const found: Partial<Record<LinkEvent, string>> = {};
      COLUMNS.forEach(([, event], index) => {
        const target = /^`([a-z_]+)`/.exec(row[at[index] ?? 0] ?? '')?.[1];
        if (target) found[event] = target;
      });
      read[state] = found;
    }
    expect(read).toEqual(LINK_TABLE);
  });

  it('L24b AC 18: waits 1, 2, 4, 8, 16, 30 and 60 s, then five minutes, within a fifth', () => {
    const waits = [1, 2, 4, 8, 16, 30, 60, 300, 300, 300].map((seconds) => seconds * 1_000);
    expect([...BACKOFF_MS, BACKOFF_LAST_MS]).toEqual(waits.slice(0, 8));
    waits.forEach((wait, count) => {
      expect(backoffMs(count, () => 0)).toBe(wait * 0.8);
      expect(backoffMs(count, () => 0.5)).toBe(wait);
      expect(backoffMs(count, () => 0.999_999)).toBeLessThanOrEqual(wait * 1.2);
    });
  });

  it('shows a link as connecting for five attempts and as offline after them', () => {
    expect([1, 5, 6].map((count) => hostStatusOf('backoff', count))).toEqual([
      'connecting',
      'connecting',
      'offline',
    ]);
    const shown = HOST_LINK_STATES.map((state) => [state, hostStatusOf(state, 9)]);
    expect(shown.filter(([, status]) => status !== 'offline')).toEqual([
      ['connecting', 'connecting'],
      ['verifying', 'connecting'],
      ['authenticating', 'connecting'],
      ['online', 'online'],
    ]);
  });
});
