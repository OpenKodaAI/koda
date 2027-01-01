import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../kernel/clock';
import { createLogger, memorySink } from '../kernel/logger';
import { AhoCorasick, selectNonOverlapping } from './aho-corasick';
import { redactingLogger } from './redacting-logger';
import { createRedactor } from './redactor';

const KEY = 'my-very-secret-value-123';

describe('Aho-Corasick', () => {
  it('L03 §5.6: caps the predicate at one match while keeping duplicate and overlapping positions for masking', () => {
    const search = new AhoCorasick(['аб🜁', 'аб🜁г', 'б🜁', 'аб🜁']);
    const sample = 'аб🜁г'.repeat(400);
    const all = search.findAll(sample);
    expect(all).toHaveLength(1600);
    expect(search.findAll(sample, 1)).toEqual(all.slice(0, 1));
    expect(search.findAll('аб', 1)).toEqual([]);
    expect(selectNonOverlapping(all)).toHaveLength(400);
    expect(selectNonOverlapping(all)[0]).toMatchObject({ start: 0, end: 5 });
  });

  it('L03 §5.6: presence agrees with redaction for overlapping values, replacements and removals', () => {
    const r = createRedactor();
    const short = 'épreuve🜁';
    const full = short + ' and suffix';
    const changed = 'changed fixture';
    const input = [
      short.slice(0, -2),
      short,
      full,
      changed,
      encodeURIComponent(full),
      'Authorization: synthetic',
    ];
    function compare() {
      for (const text of input) expect(r.containsSecret(text)).toBe(r.redact(text).hits > 0);
    }
    compare();
    r.prime('fixture', [short], 'Short');
    r.addSecret('one', 'Long', 'env', full);
    compare();
    expect(r.redact([full, short, full].join(' '))).toEqual({
      text: '[secret:Long] [secret:Short] [secret:Long]',
      hits: 3,
    });
    r.addSecret('one', 'Other', 'env', changed);
    r.release('fixture');
    compare();
    expect(r.containsSecret(full)).toBe(false);
    r.removeSecret('one');
    compare();
    expect(r.containsSecret(changed)).toBe(false);
  });

  it('finds every occurrence and keeps the leftmost-longest non-overlapping ones', () => {
    const ac = new AhoCorasick(['abc', 'abcdef', 'cde', 'xyz']);
    const all = ac.findAll('zzabcdefzzxyzabc');
    const kept = selectNonOverlapping(all).map((m) => [m.start, m.end]);
    expect(kept).toEqual([
      [2, 8],
      [10, 13],
      [13, 16],
    ]);
  });
});

describe('redactor (L03 §5.6)', () => {
  it.each([
    ['a quote and a backslash', 'Tr"ub4dor\\&3-horse'],
    ['several lines', '{\n  "type": "service_account",\n  "id": "0123456789abcdef"\n}'],
    ['plain letters', 'plainKEY-12345678'],
  ])('L03 §5.6: a value with %s is found in the text of JSON too', (_what, value) => {
    const r = createRedactor();
    r.addSecret('one', 'My "own" \\ key', 'api-key', value);
    const text = JSON.stringify({ args: { value: `for ${value}.` } });
    expect(r.containsSecret(text)).toBe(true);
    expect(JSON.parse(r.redact(text).text)).toEqual({
      args: { value: 'for [secret:My  own    key].' },
    });
    expect(r.redact(value).text).toBe('[secret:My  own    key]');
  });

  it('replaces a known value and its base64 and URL-encoded forms by [secret:<label>]', () => {
    const r = createRedactor();
    r.addSecret('sec_1', 'OpenAI', 'api-key', KEY);
    const b64 = Buffer.from(KEY).toString('base64').replace(/=+$/, '');
    const text = `a ${KEY} b ${b64} c ${encodeURIComponent('pa ss/word+long!')}`;
    r.addSecret('sec_2', 'Site', 'password', 'pa ss/word+long!');
    const out = r.redact(text);
    expect(out.text).toBe('a [secret:OpenAI] b [secret:OpenAI] c [secret:Site]');
    expect(out.hits).toBe(3);
    r.removeSecret('sec_1');
    expect(r.redact(KEY).text).toBe(KEY);
  });

  it('does not prime values shorter than 8 characters, and masks token patterns of unknown values', () => {
    const r = createRedactor();
    r.addSecret('sec_1', 'Short', 'password', 'abc1234');
    expect(r.redact('abc1234').text).toBe('abc1234');
    const out = r.redact('token ghp_abcdefghijklmnopqrstuvwxyz0123456789 end');
    expect(out.text).not.toContain('ghp_abcdefghij');
    expect(out.text).toContain('[redacted:');
  });

  it('L03 AC 54: a login password is replaced; its user name and its JSON text are not primed', () => {
    const r = createRedactor();
    const login = JSON.stringify({ username: 'ada.lovelace', password: 'hunter2-is-too-short-no' });
    r.addSecret('sec_l', 'Bank', 'login', login);
    const out = r.redact(`user ada.lovelace logged in with hunter2-is-too-short-no`);
    expect(out.text).toBe('user ada.lovelace logged in with [secret:Bank]');
    expect(r.containsSecret('ada.lovelace')).toBe(false);
    expect(r.maxSecretLength()).toBeLessThan(login.length);
  });

  it('L03 AC 54: a value split across two stream chunks shows [secret:<label>] in the output', () => {
    const r = createRedactor();
    r.addSecret('sec_1', 'Deploy key', 'env', KEY);
    const s = r.stream('job_1');
    const half = Math.floor(KEY.length / 2);
    const out =
      s.push(`${'x'.repeat(400)} prefix ${KEY.slice(0, half)}`) +
      s.push(`${KEY.slice(half)} suffix ${'y'.repeat(300)}`) +
      s.end();
    expect(out).toContain('[secret:Deploy key]');
    expect(out).not.toContain(KEY);
    expect(out).toBe(`${'x'.repeat(400)} prefix [secret:Deploy key] suffix ${'y'.repeat(300)}`);
  });

  it('primes scope values (a child process) until released', () => {
    const r = createRedactor();
    r.prime('child:1', ['proxy-password-123'], 'proxy');
    expect(r.redact('proxy-password-123').text).toBe('[secret:proxy]');
    r.release('child:1');
    expect(r.redact('proxy-password-123').text).toBe('proxy-password-123');
  });

  it('redacts nested values and Error messages (redactValue)', () => {
    const r = createRedactor();
    r.addSecret('sec_1', 'K', 'api-key', KEY);
    const out = r.redactValue({ a: [KEY], b: { c: `x${KEY}` }, e: new Error(`bad ${KEY}`) });
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it('redacts object keys, and cuts subtrees deeper than its depth limit (review M1 #17)', () => {
    const r = createRedactor();
    r.addSecret('sec_1', 'Deep', 'api-key', 'sk-deep-value-0123456789');
    let deep: unknown = { leaf: 'sk-deep-value-0123456789' };
    for (let i = 0; i < 12; i++) deep = { next: deep };
    const out = JSON.stringify(r.redactValue({ deep, ['sk-deep-value-0123456789']: 1 }));
    expect(out).not.toContain('sk-deep-value');
    expect(out).toContain('[secret:Deep]');
    expect(out).toContain('[truncated]');
  });

  it('the redacting logger masks message, fields, errors and child bindings', () => {
    const r = createRedactor();
    r.addSecret('sec_1', 'K', 'api-key', KEY);
    const sink = memorySink();
    const inner = createLogger({ clock: new FakeClock(), sinks: [sink], level: 'debug' });
    const logger = redactingLogger(inner, r).child({ value: KEY });
    logger.error(`failed with ${KEY}`, { error: new Error(KEY), nested: { v: KEY } });
    expect(JSON.stringify(sink.records)).not.toContain(KEY);
    expect(JSON.stringify(sink.records)).toContain('[secret:K]');
  });

  it('adv-m3 tools #17: a long JWT and a PEM block split across chunks never reach the stream', () => {
    const r = createRedactor();
    const payload = 'A'.repeat(900);
    const jwt = `eyJhbGciOiJIUzI1NiJ9.eyJ${payload}.sig_${'b'.repeat(40)}`;
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${'MIIEpAIBAAKCAQEA'.repeat(80)}\n-----END RSA PRIVATE KEY-----`;
    for (const secret of [jwt, pem]) {
      const s = r.stream('job_1');
      const text = `before ${secret} after\n`;
      let out = '';
      for (let i = 0; i < text.length; i += 100) out += s.push(text.slice(i, i + 100));
      out += s.end();
      expect(out).not.toContain(payload.slice(0, 50));
      expect(out).not.toContain('MIIEpAIBAAKCAQEA');
      expect(out).toContain('before ');
      expect(out).toContain(' after');
    }
  });

  it('adv-m3 tools #17: the pattern hold-back is bounded and releases ordinary text', () => {
    const r = createRedactor();
    const s = r.stream('job_2');
    // A word with a token prefix is released as soon as it ends.
    expect(s.push(`task-runner started ${'y '.repeat(300)}`)).toContain('task-runner');
    // An open PEM header is held, but never more than 16 KiB.
    let out = s.push('-----BEGIN PRIVATE KEY-----\n');
    for (let i = 0; i < 40; i++) out += s.push('x'.repeat(1_000));
    expect(out.length).toBeGreaterThan(10_000);
  });
});
