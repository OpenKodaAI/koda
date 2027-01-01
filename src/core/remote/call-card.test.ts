import { describe, expect, it } from 'vitest';
import { cardOf } from './call-card';

/** What the person reads before they say yes (L09 §5.8). A stranger chose each word of the input. */

const deps = {
  redact: (text: string) => text.replaceAll('sk-canary', '[secret]'),
  nameOf: (id: string) => (id === 'agt_1' ? 'Rune' : undefined),
};
const card = (input: unknown, { path = 'agents.delete', sensitive = false } = {}) =>
  cardOf({ path, input, sensitive, device: 'Phone' }, deps).map(
    ({ labelKey, value }) => `${labelKey.replace('approval.remote.', '')} ${value}`,
  );

it('names the device, the action and what it acts on', () => {
  expect(card({ id: 'agt_1', cancelRuns: true, idempotencyKey: 'k', gone: undefined })).toEqual([
    'device Phone',
    'action agents.delete',
    'input id: Rune (agt_1)',
    'input cancelRuns: true',
  ]);
  expect(card(undefined)).toEqual(['device Phone', 'action agents.delete']);
});

it('shows no secret of an input, also deep in it and in an address', () => {
  const text = card({
    note: 'my sk-canary',
    url: 'https://ada:hunter2@example.com/a?token=t1#t2',
    list: [{ url: 'https://ada:hunter2@example.com/b?token=t1' }],
  }).join('\n');
  expect(text).toContain('note: my [secret]');
  expect(text).toContain('url: https://[…]@example.com/a?[…]#[…]');
  for (const secret of ['canary', 'ada', 'hunter2', 't1', 't2']) expect(text).not.toContain(secret);
});

it('says what it leaves out: a sensitive field, too many of them, a long text', () => {
  const path = 'code.writeTerminal';
  expect(card({ id: 'trm_1', data: 'rm -rf /' }, { path, sensitive: true })).toEqual([
    'device Phone',
    `action ${path}`,
    'input id: trm_1',
    'hidden data',
  ]);
  // A sensitive procedure that nobody listed shows no value at all.
  expect(card({ key: 'v' }, { path: 'x.new', sensitive: true }).slice(2)).toEqual(['hidden key']);
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i.toString()}`, i]));
  expect(card(many).at(-1)).toBe('hidden f14, f15, f16, f17, f18, f19');
  const long = card({ text: 'a'.repeat(5_000) });
  expect(long.at(-1)).toBe('truncated true');
  expect(long[2]?.length).toBeLessThan(620);
});

describe('R4789: the parts of a text that are not shown', () => {
  const source = (text: string) => card({ source: text }).slice(2);

  it('gives each a row that names the kind, and marks the place', () => {
    expect(source('https://git.example/repo.git?ref=evil#frag')).toEqual([
      'input source: https://git.example/repo.git?[…]#[…]',
      'hidden source (query, fragment)',
    ]);
    expect(source('https://ada:hunter2@git.example:8443/r')).toEqual([
      'input source: https://[…]@git.example:8443/r',
      'hidden source (user, password)',
    ]);
    expect(source('see https://git.example/r?token=t1 today')).toEqual([
      'input source: see https://git.example/r?[…] today',
      'hidden source (query)',
    ]);
    expect(source('a sk-canary')).toEqual(['input source: a [secret]', 'hidden source (secret)']);
    expect(source('https://git.example/repo.git')).toHaveLength(1);
    expect(source('what? yes# a://')).toHaveLength(1);
    expect(
      card({ list: [{ 'https://a.example/?t1': 1, 'https://a.example/?t2': 2 }] }).slice(2),
    ).toEqual([
      'input list: [{"https://a.example/?[…]":1,"https://a.example/?[…]…":2}]',
      'hidden list (query)',
    ]);
  });

  it('shows an address as it came, so no other host than the one of the call stands there', () => {
    expect(source('https://good.example\\@evil.example/repo.git')).toEqual([
      'input source: https://good.example\\@evil.example/repo.git',
    ]);
    expect(source('HTTPS://Git.Example:443/a/../b')).toEqual([
      'input source: HTTPS://Git.Example:443/a/../b',
    ]);
  });

  it('shows no secret of an address that readers read in two ways', () => {
    for (const text of [
      'https://ada:hunter2@good.example\\@evil.example/a?t1',
      'https://ada:hun\\hunter2@evil.example/',
      'https://ada:hunter2\t@evil.example/?t1',
      ' https://ada:hunter2@evil.example/?a b=t1#t2',
      'git+ssh://ada:hunter2@evil.example/r',
      'https://a.example/?u=https://b.example/?t1',
    ])
      for (const secret of ['ada', 'hunter2', 't1', 't2'])
        expect(source(text).join(), text).not.toContain(secret);
  });

  it('takes no longer for a long text without an address', () => {
    const from = performance.now();
    source('a'.repeat(2_000_000));
    expect(performance.now() - from).toBeLessThan(2_000);
  });
});
