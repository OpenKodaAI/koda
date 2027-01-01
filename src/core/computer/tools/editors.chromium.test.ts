import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** An editor holds the text after the call, or the answer says that it does not (R5231). Real Chromium. */
const executable = installedChromium();
const NOTE = `<div id=ed contenteditable role=textbox aria-label=Note>old</div>`;
/** `on` handles an event of the editor, and `draw` shows its own model. */
const model = (script: string) =>
  `${NOTE}<script>const draw = (text) => { ed.textContent = text; };
   const on = (type, work) => ed.addEventListener(type, work); ${script}</script>`;

describe.skipIf(executable === null)('text for an editor', { timeout: 90_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());

  const write = async (body: string, text = 'new plan') => {
    w.sites['shop.test/'] = body;
    const page = await w.call('browser_open', { url: 'http://shop.test/' });
    const answer = await w.call('browser_type', { ref: refOf(page, 'Note'), text }).then(
      (said) => said.split('\n')[0] ?? '',
      (error: unknown) => {
        const { code, detail } = error as { code?: string; detail?: string };
        return `Error ${String(code)}: ${String(detail)}`;
      },
    );
    return { answer, holds: await w.page().evaluate(`document.getElementById('ed')?.innerText`) };
  };

  it.each([
    ['is plain', NOTE],
    [
      'reads its document after a change',
      model(`window.model = ''; new MutationObserver(() => { window.model = ed.textContent; })
        .observe(ed, { childList: true, characterData: true, subtree: true });`),
    ],
    [
      'draws from the data of the event',
      model(
        `on('beforeinput', (e) => { e.preventDefault(); if (e.inputType === 'insertText') draw(e.data); });`,
      ),
    ],
    [
      'draws a moment later',
      model(
        `on('beforeinput', (e) => { e.preventDefault(); setTimeout(() => draw(e.data), 300); });`,
      ),
    ],
    [
      'listens to textInput',
      model(`on('textInput', (e) => { e.preventDefault(); draw(e.data); });`),
    ],
    [
      'has parts that nobody can edit',
      model(
        `on('input', () => { if (!ed.querySelector('i')) ed.insertAdjacentHTML('beforeend', '<i contenteditable=false></i>'); });`,
      ),
    ],
  ])('an editor that %s holds the text', async (_kind, body) => {
    expect(await write(body)).toEqual({ answer: 'Typed 8 characters.', holds: 'new plan' });
  });

  it.each([
    [
      'places the text by the ranges of the event',
      'before',
      model(`on('beforeinput', (e) => { e.preventDefault();
        if (e.getTargetRanges().length > 0) draw(e.data); });`),
    ],
    [
      'takes only events of the browser',
      'before',
      model(`on('beforeinput', (e) => { e.preventDefault(); if (e.isTrusted) draw(e.data); });`),
    ],
    [
      'takes the characters from the keys',
      'before',
      model(`on('keydown', (e) => { if (e.key.length === 1) draw(ed.textContent + e.key); e.preventDefault(); });
        on('beforeinput', (e) => e.preventDefault());`),
    ],
    ['can only be read', 'before', model(`on('beforeinput', (e) => e.preventDefault());`)],
    [
      'writes something else',
      'another text',
      model(`on('beforeinput', (e) => { e.preventDefault(); draw('n'); });`),
    ],
    ['goes away', 'not there any more', model(`on('input', () => ed.remove());`)],
  ])('an editor that %s is an error with a way out', async (_kind, says, body) => {
    const { answer, holds } = await write(body);
    expect(answer).toMatch(/^Error tool\.invalid_input: The page did not keep the text\./);
    expect(answer).toContain(says);
    expect(answer).toContain('browser_take_over');
    expect(holds).not.toBe('new plan');
  });

  it('an editor that does not let its text go is not empty', async () => {
    const { answer } = await write(model(`on('beforeinput', (e) => e.preventDefault());`), '');
    expect(answer).toContain('The page did not keep the text.');
    expect((await write(NOTE, '')).answer).toBe('Typed 0 characters.');
  });

  it('lines, and a part of an editor that draws itself again', async () => {
    const lines = await write(NOTE, 'one\ntwo');
    expect(lines.answer).toBe('Typed 7 characters.');
    const part = `<div id=ed contenteditable><p>first</p><p role=textbox aria-label=Note>old</p></div>
      <script>ed.addEventListener('beforeinput', (e) => { e.preventDefault();
        ed.innerHTML = '<p>first</p><p>' + e.data + '</p>'; });</script>`;
    expect(await write(part)).toMatchObject({ answer: 'Typed 8 characters.' });
  });

  it('a field whose page empties it or puts the old text back is an error too', async () => {
    const field = (script: string) => `<input id=ed aria-label=Note value=old oninput="${script}">`;
    expect((await write(field(`this.value = ''`))).answer).toContain('The field is empty now.');
    expect((await write(field(`this.value = 'old'`))).answer).toContain('what it had before');
    expect((await write(field(''))).answer).toBe('Typed 8 characters.');
  });

  it('an editor in a component and one in a frame of another site', async () => {
    w.sites['ads.test/ad'] = NOTE;
    w.sites['shop.test/'] = `<div id=host></div><iframe src="http://ads.test/ad"></iframe><script>
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<div id=ed contenteditable role=textbox aria-label=Inner>old</div>';</script>`;
    const page = await w.call('browser_open', { url: 'http://shop.test/' });
    for (const [name, text] of [
      ['Inner', 'in shadow'],
      ['Note', 'in frame'],
    ] as const)
      expect(await w.call('browser_type', { ref: refOf(page, name), text })).toContain('Typed');
    expect(await w.page().evaluate(`host.shadowRoot.getElementById('ed').innerText`)).toBe(
      'in shadow',
    );
    expect(await w.page().frames()[1]?.evaluate('ed.innerText')).toBe('in frame');
  });
});
