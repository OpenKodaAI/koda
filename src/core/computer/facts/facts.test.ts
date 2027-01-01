import { describe, expect, it } from 'vitest';
import { CLASS_RULES, classifyTarget, riskOf } from './classify';
import { grantDomain, originOf } from './domain';
import { sameTarget, type TargetFacts } from './target';

const target = (over: Partial<TargetFacts> = {}): TargetFacts => ({
  role: 'button',
  name: 'Next',
  texts: [],
  type: 'button',
  form: null,
  frameUrl: 'https://shop.test/',
  ...over,
});
const classes = (over: Partial<TargetFacts>) => classifyTarget(target(over)).escalation;

describe('the class of an element (L23 §5.5)', () => {
  it.each([
    ['spend', 'Place order', 'Placeholder'],
    ['spend', 'Buy now', 'Buyer guide'],
    ['spend', 'Finalizar compra', 'Comprador'],
    ['spend', 'PAGAR', 'Página'],
    ['send', 'Send', 'Sender name'],
    ['send', 'Enviar mensagem', 'Envelope'],
    ['delete', 'Delete account', 'Deleted items'],
    ['delete', 'Excluir', 'Exclusivo'],
    ['publish', 'Publish', 'Publisher'],
    ['publish', 'Publicar', 'Público'],
  ] as const)('L23 AC 10: %s for "%s" and not for "%s"', (name, word, neighbor) => {
    expect(classes({ name: word })).toContain(name);
    expect(classes({ name: neighbor })).toEqual([]);
    // The same word in what the page holds beside the name.
    expect(classes({ texts: [word] })).toContain(name);
  });

  it('L23 AC 10: accents, case and look-alike letters do not hide a word', () => {
    expect(classes({ name: 'CONCLUÍR COMPRA' })).toContain('spend');
    expect(classes({ name: 'ｂｕｙ now' })).toContain('spend');
    expect(classes({ name: 'B\u200buy now' })).toContain('spend');
  });

  it('L23 AC 10: an element without a name asks each time, also in an unknown role', () => {
    expect(classifyTarget(target({ name: '' })).unnamed).toBe(true);
    expect(classifyTarget(target({ name: '  \u200b ' })).unnamed).toBe(true);
    expect(classifyTarget(target({ name: '\ue001' })).unnamed).toBe(true);
    expect(classifyTarget(target({ name: 'x' })).unnamed).toBe(false);
  });

  it('L23 §5.5: each class has one row, and only pointer and keyboard and navigation offer a grant', () => {
    const always = Object.entries(CLASS_RULES).filter(([, rule]) => rule.asks === 'always');
    expect(always.map(([name]) => name).sort()).toEqual(['credential', 'system', 'upload']);
    for (const [, rule] of always) expect(rule.grant).toBe(false);
    expect(riskOf('pointer', ['spend'])).toEqual(['computer', 'spend']);
    expect(riskOf('upload', [])).toEqual(['computer', 'send']);
  });
});

describe('the site of a grant (R4448)', () => {
  it.each([
    ['https://a.shop.co.uk/x', 'shop.co.uk'],
    ['https://shop.co.uk', 'shop.co.uk'],
    ['https://co.uk/', 'co.uk'],
    ['https://ada.github.io/', 'ada.github.io'],
    ['http://127.0.0.1:3000/', '127.0.0.1'],
    ['http://localhost:3000/', 'localhost'],
    ['about:blank', null],
    ['data:text/html,hi', null],
    ['nonsense', null],
  ])('%s has %s', (url, domain) => {
    expect(grantDomain(url)).toBe(domain);
  });

  it('an origin has a scheme, a host and a port', () => {
    expect(originOf('https://Shop.test:443/a')).toBe('https://shop.test');
    expect(originOf('http://shop.test:81/a')).toBe('http://shop.test:81');
    expect(originOf('about:srcdoc')).toBeNull();
  });
});

it('R4449: another name, form or frame origin is another element', () => {
  const before = target({ form: { action: 'https://shop.test/a', method: 'get', button: '' } });
  expect(sameTarget(before, { ...before })).toBe(true);
  expect(sameTarget(before, { ...before, name: 'Pay' })).toBe(false);
  expect(
    sameTarget(before, {
      ...before,
      form: { action: 'https://shop.test/pay', method: 'get', button: '' },
    }),
  ).toBe(false);
  expect(sameTarget(before, { ...before, frameUrl: 'https://evil.test/' })).toBe(false);
});
