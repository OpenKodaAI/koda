import { describe, expect, it } from 'vitest';
import type { HostDetailView } from '@/services';
import { draftOf, type EnvRow } from './draft';
import { addEdits, elsewhere, patchOf } from './edits';

const host = (change: object = {}) =>
  ({
    id: 'hst_1',
    name: 'mac-mini',
    address: 'mini.example.com',
    port: 22,
    auth: 'key',
    keyPath: '/keys/one',
    transport: 'ssh2',
    mode: 'agentless',
    concurrency: 4,
    env: [
      { key: 'PLAIN', value: 'a' },
      { key: 'TOKEN', secret: true },
    ],
    agentForwarding: true,
    keepConnected: false,
    ...change,
  }) as unknown as HostDetailView;
const start = draftOf(host());
const row = (key: string, value: string, more: Partial<EnvRow> = {}): EnvRow => ({
  key,
  value,
  secret: false,
  stored: false,
  ...more,
});
const TOKEN = row('TOKEN', '', { secret: true, stored: true });

describe('R5447: a save of a host sends what this person changed', () => {
  it('sends one field and nothing else', () => {
    expect(patchOf(start, { concurrency: '3' }, host({ agentForwarding: false }))).toEqual({
      concurrency: 3,
    });
  });

  it('sends nothing when the other window saved the same, or the value was put back', () => {
    expect(patchOf(start, { port: '2222' }, host({ port: 2222 }))).toEqual({});
    expect(patchOf(start, { port: '22' }, host())).toEqual({});
  });

  it('does not take a field that a group of the form gave with its old value', () => {
    expect(addEdits(start, {}, { ...start, port: '2222' })).toEqual({ port: '2222' });
  });

  it('keeps a variable and a secret that another window added', () => {
    const now = host({
      env: [...host().env, { key: 'THEIRS', value: 'b' }, { key: 'THEIR_TOKEN', secret: true }],
    });
    expect(patchOf(start, { env: [row('PLAIN', 'mine'), TOKEN] }, now).env).toEqual([
      { key: 'PLAIN', value: 'mine' },
      { key: 'TOKEN', secret: true },
      { key: 'THEIRS', value: 'b' },
      { key: 'THEIR_TOKEN', secret: true },
    ]);
  });

  it('does not bring back a secret that another window removed', () => {
    const now = host({ env: [{ key: 'PLAIN', value: 'a' }] });
    expect(patchOf(start, { env: [row('PLAIN', 'mine'), TOKEN] }, now).env).toEqual([
      { key: 'PLAIN', value: 'mine' },
    ]);
  });

  it('removes and renames only the rows of this person', () => {
    const now = host({ env: [...host().env, { key: 'THEIRS', value: 'b' }] });
    expect(patchOf(start, { env: [row('RENAMED', 'a')] }, now).env).toEqual([
      { key: 'THEIRS', value: 'b' },
      { key: 'RENAMED', value: 'a' },
    ]);
  });

  it('a row that both changed is said, and the one of this person is sent', () => {
    const now = host({
      env: [
        { key: 'PLAIN', value: 'theirs' },
        { key: 'TOKEN', secret: true },
      ],
    });
    const edits = { env: [row('PLAIN', 'mine'), TOKEN] };
    expect(elsewhere(start, edits, draftOf(now)).bothEnv).toEqual(['PLAIN']);
    expect(patchOf(start, edits, now).env).toContainEqual({ key: 'PLAIN', value: 'mine' });
  });

  it('a new value of a secret goes with its form, over the newest list', () => {
    const edits = { env: [row('PLAIN', 'a'), { ...TOKEN, value: 'typed' }] };
    const now = host({ env: [{ key: 'PLAIN', value: 'a' }] });
    // The other window removed the secret, and this one has a new value for it.
    expect(elsewhere(start, edits, draftOf(now)).bothEnv).toEqual(['TOKEN']);
    expect(patchOf(start, edits, now, 'sfm_1')).toEqual({
      env: [
        { key: 'PLAIN', value: 'a' },
        { key: 'TOKEN', secret: true },
      ],
      secretFormId: 'sfm_1',
    });
    expect(JSON.stringify(patchOf(start, edits, now, 'sfm_1'))).not.toContain('typed');
  });

  it('sends the list with a new value of a stored secret, which looks the same in it', () => {
    const edits = { env: [row('PLAIN', 'a'), { ...TOKEN, value: 'typed' }] };
    expect(patchOf(start, edits, host(), 'sfm_1')).toEqual({
      env: [
        { key: 'PLAIN', value: 'a' },
        { key: 'TOKEN', secret: true },
      ],
      secretFormId: 'sfm_1',
    });
  });

  it('tells what both changed from what only the other window changed', () => {
    const now = draftOf(host({ address: 'other.example.com', port: 2222, agentForwarding: false }));
    expect(elsewhere(start, { address: 'mine.example.com', port: '2222' }, now)).toEqual({
      both: ['address'],
      theirs: ['port', 'agentForwarding'],
      bothEnv: [],
      theirsEnv: [],
    });
  });
});
