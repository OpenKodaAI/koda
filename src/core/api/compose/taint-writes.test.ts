import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Workspace } from '../../workspace';
import type { Kernel } from './types';
import { trackFileChanges } from './taint-writes';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

it.each([
  { system: 'POSIX', root: '/home/ada/work', slash: '/' },
  { system: 'Windows', root: 'D:\\work', slash: '\\' },
])(
  'L09 §5.15: the marks of a folder follow it to its new name on a $system host',
  async ({ root, slash }) => {
    const path = (...names: string[]) => [root, ...names].join(slash);
    const files = new Map([
      [path('new', 'a.txt'), 'one'],
      [path('new', 'in', 'b.txt'), 'two'],
    ]);
    const folders = new Map([
      [path('new'), ['a.txt', 'in']],
      [path('new', 'in'), ['b.txt']],
    ]);
    const workspace = {
      target: { kind: 'host', hostId: 'hst_1' },
      lstat: (name: string) => {
        const text = files.get(name);
        if (text !== undefined) return Promise.resolve({ kind: 'file', size: text.length });
        return Promise.resolve(folders.has(name) ? { kind: 'dir', size: 0 } : null);
      },
      readFile: (name: string) => Promise.resolve(Buffer.from(files.get(name) ?? '')),
      readNames: (name: string) => Promise.resolve(folders.get(name) ?? []),
    } as unknown as Workspace;

    const told: unknown[] = [];
    const row = { session_id: 'ses_1', agent_id: 'agt_1' };
    const db = {
      conn: { prepare: () => ({ get: () => row }) },
      write: (work: (tx: null) => void) => work(null),
    };
    const guardrails = {
      policy: {
        taint: {
          needsFingerprints: () => true,
          filesChanged: (change: { hostId: string; files: unknown[] }) =>
            told.push(change.hostId, ...change.files),
        },
      },
      scope: () => ({ write: [root], denylist: [], caseInsensitive: slash === '\\' }),
    } as unknown as Parameters<typeof trackFileChanges>[1];

    const move = { from: path('old'), to: path('new') };
    await trackFileChanges(
      { db } as unknown as Pick<Kernel, 'db'>,
      guardrails,
      'run_1',
      [move.to],
      {
        move,
        workspace,
      },
    );
    expect(told).toHaveLength(3);
    expect(told).toEqual(
      expect.arrayContaining([
        'hst_1',
        { path: path('new', 'a.txt'), from: path('old', 'a.txt'), sha256: sha('one') },
        { path: path('new', 'in', 'b.txt'), from: path('old', 'in', 'b.txt'), sha256: sha('two') },
      ]),
    );
  },
);
