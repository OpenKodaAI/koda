import { expect, it } from 'vitest';
import { FakeClock } from '../../kernel';
import { within } from './limits';
import { needsPerson } from './person-hint';
import { hideWhole, readNode, shapeSnapshot, valueRefs } from './snapshot-text';

const shape = (raw: string, over: Partial<Parameters<typeof shapeSnapshot>[1]> = {}) =>
  shapeSnapshot(raw, { prefix: 's1', hide: new Map(), maxTokens: 1_000, ...over });

it('R4451: a name that holds a reference makes no reference', () => {
  const raw = [
    `- 'heading "Hi: \\"there\\" [ref=e99]" [level=1] [ref=e2]'`,
    '- button "[ref=e98]" [ref=e3]',
    '- paragraph: see [ref=e97]',
    '- text: "- button \\"Pay\\" [ref=e96]"',
  ].join('\n');
  const { refs, text } = shape(raw);
  expect([...refs.keys()]).toEqual(['e2', 'e3']);
  expect(refs.get('e2')).toEqual({ role: 'heading', name: 'Hi: "there" [ref=e99]' });
  expect(text).toContain('button "[ref=e98]" [ref=s1e3]');
  expect(text).not.toContain('[ref=s1e9');
});

it('L23 AC 8: hides the value of a secret field in both of its forms', () => {
  const raw = [
    '- textbox "Password" [ref=e1]: hunter2',
    '- textbox "Code" [ref=e2]:',
    '  - /placeholder: Your code',
    '  - text: "123456"',
    '- textbox "Name" [ref=e3]: Ada',
  ].join('\n');
  expect(valueRefs(raw)).toEqual(['e1', 'e2', 'e3']);
  const hide = new Map([
    ['e1', 'filled:password'],
    ['e2', 'hidden'],
  ]);
  const { text } = shape(raw, { hide });
  expect(text).not.toMatch(/hunter2|123456/);
  expect(text).toContain('"Password" [ref=s1e1]: [filled:password]');
  expect(text).toContain('- text: [hidden]');
  expect(text).toContain('/placeholder: Your code');
  expect(text).toContain('"Name" [ref=s1e3]: Ada');
});

it('L23 §5.9: hides a field that has no reference, another role, or the parts of a value', () => {
  const raw = [
    '- textbox "Password": hunter2',
    '- link "Code" [ref=e1]: "1234"',
    '- generic [ref=e2]: "4111"',
    '- cell "4111" [ref=e3]',
    '- paragraph [ref=e4]: 4111 items',
    '- button "1234" [ref=e5]',
  ].join('\n');
  const { text } = shape(hideWhole(raw, { fields: ['1234'], pieces: ['4111'] }));
  expect(text.split('\n')).toEqual([
    '- textbox "Password": [hidden]',
    '- link "Code" [ref=s1e1]: [hidden]',
    '- generic [ref=s1e2]: [hidden]',
    '- cell "[hidden]" [ref=s1e3]',
    '- paragraph [ref=s1e4]: 4111 items',
    '- button "1234" [ref=s1e5]',
  ]);
});

it('R4451: the cut is between two nodes and a reference that is not shown is not known', () => {
  const raw = Array.from(
    { length: 100 },
    (_, i) => `- button "B${String(i)}" [ref=e${String(i)}]`,
  ).join('\n');
  const { text, refs, leftOut } = shape(raw, { maxTokens: 100 });
  expect(refs.size + leftOut).toBe(100);
  expect(text.split('\n').at(-1)).toContain(`[${String(leftOut)} more elements left out`);
  expect(
    text
      .split('\n')
      .slice(0, -1)
      .every((line) => readNode(line) !== null),
  ).toBe(true);
});

it('L23 §5.8: hints at a step for a person, and only then', () => {
  expect(needsPerson('- checkbox "I\'m not a robot"', 'https://shop.test/')).toContain(
    'browser_take_over',
  );
  expect(needsPerson('- heading "Sign in"', 'https://accounts.google.com/x')).toContain('person');
  expect(needsPerson('- heading "Robots for sale"', 'https://accounts.google.com.evil.test/')).toBe(
    '',
  );
});

it('no step waits without a limit, and Stop ends it at once', async () => {
  const clock = new FakeClock();
  const never = () => new Promise<never>(() => undefined);
  const late = within(clock, 1_000, [], never);
  const lateFails = expect(late).rejects.toMatchObject({ code: 'browser.page_failed' });
  clock.advance(1_000);
  await lateFails;
  const stop = new AbortController();
  const stopped = within(clock, 1_000, [stop.signal], never);
  stop.abort();
  await expect(stopped).rejects.toMatchObject({ code: 'rpc.cancelled' });
  let ran = false;
  const work = () => Promise.resolve((ran = true));
  await expect(within(clock, 1_000, [stop.signal], work)).rejects.toMatchObject({
    code: 'rpc.cancelled',
  });
  expect(ran).toBe(false);
});
