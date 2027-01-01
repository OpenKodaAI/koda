import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** A value of the vault is in the page as a whole, or not at all (R5223). Real Chromium. */
const executable = installedChromium();
const SECRET = 'secret://sec_01JM0CK0000000000000000001';
const PASSWORD = 'Kx9-canary-pass-word';

describe.skipIf(executable === null)('a value that has to be whole', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
    w.secrets.set(SECRET, {
      kind: 'login',
      label: 'Shop',
      allowedOrigins: ['http://shop.test'],
      requestedByAgent: null,
      value: JSON.stringify({
        username: 'ada@shop.test',
        password: PASSWORD,
        totpSeed: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      }),
    });
  });
  afterEach(() => w.close());
  const js = <T>(code: string) => w.page().evaluate(code) as Promise<T>;
  const values = () => js<string[]>(`[...document.querySelectorAll('input')].map((b) => b.value)`);
  const fill = async (body: string, name: string, field: string) => {
    w.sites['shop.test/'] = body;
    const page = await w.call('browser_open', { url: 'http://shop.test/' });
    return w
      .call('browser_fill_secret', { ref: refOf(page, name), secret_ref: SECRET, field })
      .then(
        (text) => text.split('\n')[0] ?? '',
        (error: unknown) => {
          const { code, detail } = error as { code?: string; detail?: string };
          return `Error ${String(code)}: ${String(detail)}`;
        },
      );
  };
  const box = (n: number, more = '') =>
    `<input aria-label="Digit ${String(n)}" maxlength=1 inputmode=numeric ${more}>`;
  const boxes = (count: number, more = '') =>
    Array.from({ length: count }, (_, at) => box(at + 1, more)).join('');
  const NEXT = `<script>
    const all = [...document.querySelectorAll('input[maxlength="1"]')];
    window.heard = '';
    all.forEach((one, at) => one.addEventListener('input', () => {
      window.heard += at + 1;
      if (one.value && all[at + 1]) all[at + 1].focus();
    }));
  </script>`;
  const PARTIAL =
    /^Error tool\.invalid_input: .*No part of it is in the page\. Call browser_take_over/;

  it.each([
    ['of a form', `<form>${boxes(6)}</form>`],
    ['without a form', `<div>${boxes(6)}</div>`],
    ['in groups', `<form><p>${boxes(3)}</p>-<p>${boxes(3)}</p></form>`],
    ['that hold an earlier code', `<form>${boxes(6, 'value=9')}</form>`],
    [
      'beside other fields',
      `<form><input aria-label=Mail>${boxes(6)}<input aria-label=Name></form>`,
    ],
  ])('a code goes over the six fields %s', async (_, body) => {
    expect(await fill(body + NEXT, 'Digit 1', 'totp')).toBe('Filled the totp.');
    const digits = (await js<string[]>(`all.map((one) => one.value)`)).join('');
    expect(digits).toMatch(/^\d{6}$/);
    expect(await js('window.heard')).toBe('123456');
    expect((await values()).filter((value) => value.length > 1)).toEqual([]);
  });

  it.each([
    ['too few fields', `<form>${boxes(4)}</form>`],
    ['too many fields', `<form>${boxes(8)}</form>`],
    ['fields of another form', `<div><form>${boxes(3)}</form><form>${boxes(3)}</form></div>`],
    ['a hidden field', `<form>${boxes(5)}${box(6, 'style="display:none"')}</form>`],
    ['a field that cannot change', `<form>${boxes(5)}${box(6, 'readonly')}</form>`],
    ['one short field', `<form>${box(1)}</form>`],
  ])('a code does not go into %s, and no digit stays', async (_, body) => {
    const answer = await fill(body, 'Digit 1', 'totp');
    expect(answer).toMatch(/^Error /);
    expect(answer).not.toContain('Nothing was done');
    expect((await values()).join('')).toBe('');
  });

  it('a page that empties a field in the middle of a code gets none of it', async () => {
    const script = `<script>
      const all = [...document.querySelectorAll('input')];
      all[3].addEventListener('input', () => { if (all[3].value) all[0].value = ''; });</script>`;
    expect(await fill(`<form>${boxes(6)}</form>${script}`, 'Digit 1', 'totp')).toMatch(PARTIAL);
    expect((await values()).join('')).toBe('');
  });

  it('a page that spreads a code over its fields by itself is left alone', async () => {
    const body = `<form><input aria-label="Digit 1">${boxes(5).replace('Digit 1', 'Second')}</form><script>
      const all = [...document.querySelectorAll('input')];
      all[0].addEventListener('input', () => {
        const code = all[0].value;
        if (code.length > 1) all.forEach((one, at) => { one.value = code[at] ?? ''; });
      });</script>`;
    expect(await fill(body, 'Digit 1', 'totp')).toBe('Filled the totp.');
    expect((await values()).join('')).toMatch(/^\d{6}$/);
  });

  it('a password that the field cuts does not go in', async () => {
    const short = '<input type=password aria-label=Password maxlength=8>';
    expect(await fill(short, 'Password', 'password')).toMatch(PARTIAL);
    expect(await values()).toEqual(['']);
    const cut = `<input type=password aria-label=Password><script>
      const p = document.querySelector('input');
      p.addEventListener('input', () => { p.value = p.value.slice(0, 8); });</script>`;
    const answer = await fill(cut, 'Password', 'password');
    expect(answer).toMatch(PARTIAL);
    expect(answer).not.toContain(PASSWORD);
    expect(await values()).toEqual(['']);
  });

  it('a page that only listens to keys hears one that says nothing', async () => {
    const body = `<input aria-label=Password type=password id=p><button id=go disabled>Sign in</button>
      <script>
        window.keys = [];
        for (const type of ['keydown', 'input', 'keyup'])
          p.addEventListener(type, (e) => keys.push([type, e.key ?? null, e.isTrusted, p.value.length > 0]));
        p.addEventListener('keyup', () => { go.disabled = p.value.length < 8; });</script>`;
    expect(await fill(body, 'Password', 'password')).toBe('Filled the password.');
    expect(await js('go.disabled')).toBe(false);
    expect(await js('window.keys')).toEqual([
      ['keydown', 'Unidentified', false, false],
      ['input', null, false, true],
      ['keyup', 'Unidentified', false, true],
    ]);
  });
});
