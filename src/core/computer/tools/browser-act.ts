import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { AnyToolSpec } from '../../tools';
import { RefSchema } from './view';
import { keysTo } from './guard';
import { askElement } from './isolated';
import { scrollTool } from './browser-scroll';
import { copies, moves, pageChord, usesClipboard, writes } from './keys';
import { STEP_MS } from './limits';
import { computerTool, type Env } from './operation';
import { activePage, elementPlan, refPlan } from './pages';
import { clickElement, hoverElement, noFrame } from './pointer';
import { focused, type Target } from './target';
import { typeText } from './writer';

const ACTS: readonly ToolClass[] = ['computer', 'send', 'spend', 'publish', 'delete'];
const POPUP_MS = 300;

const invalid = (detail: string) => new KodaError('tool.invalid_input', { detail });
const words = ({ facts }: Target) => (facts.name === '' ? `the ${facts.role}` : `"${facts.name}"`);

function noFile({ facts }: Target) {
  if (facts.type === 'file')
    throw invalid('This is a file field. Use browser_upload with a file of this conversation.');
}

const click = (env: Env) =>
  computerTool(env, {
    name: 'browser_click',
    kind: 'browser',
    description:
      'Clicks the element with this ref. The person may be asked first. If the element changed after the question, nothing is clicked and you get the page as it is now.',
    input: z.strictObject({ ref: RefSchema }),
    listed: ACTS,
    plan: ({ ref }, ctx) =>
      refPlan(env, ctx, ref, {
        source: 'browser_click',
        class: 'pointer',
        name: 'click',
        params: { ref },
        intent: 'click',
        refuse: noFile,
        async act(target, again) {
          // A new tab says that it exists only after the click.
          const page = target.frame.page();
          let opened = false;
          const seen = () => (opened = true);
          page.once('popup', seen);
          await clickElement(env.clock, target, again).finally(() => page.off('popup', seen));
          if (!opened)
            await page.waitForEvent('popup', { timeout: POPUP_MS }).catch(() => undefined);
          return `Clicked ${words(target)}.`;
        },
      }),
  });

const hover = (env: Env) =>
  computerTool(env, {
    name: 'browser_hover',
    kind: 'browser',
    description: 'Moves the pointer over the element with this ref, for menus and hints.',
    input: z.strictObject({ ref: RefSchema }),
    listed: ['computer'],
    plan: ({ ref }, ctx) =>
      refPlan(env, ctx, ref, {
        source: 'browser_hover',
        class: 'pointer',
        name: 'hover',
        params: { ref },
        intent: 'none',
        classified: false,
        async act(target, again) {
          await hoverElement(target, again);
          return `The pointer is over ${words(target)}.`;
        },
      }),
  });

const type = (env: Env) =>
  computerTool(env, {
    name: 'browser_type',
    kind: 'browser',
    description:
      'Puts text into the field with this ref, in the place of what is there. submit presses Enter after it. Never type a password or a code: use browser_fill_secret, or browser_take_over.',
    input: z.strictObject({
      ref: RefSchema,
      text: z.string().max(20_000),
      submit: z.boolean().default(false),
    }),
    listed: ACTS,
    async plan({ ref, text, submit }, ctx) {
      if (text.includes('secret://'))
        throw new KodaError('tool.secret_ref_not_accepted', {
          detail: 'browser_type does not accept a secret reference. Use browser_fill_secret.',
        });
      return refPlan(env, ctx, ref, {
        source: 'browser_type',
        class: 'keyboard',
        name: 'type',
        params: { ref, characters: text.length, submit },
        intent: submit ? 'enter' : 'none',
        refuse: noFile,
        async act(target, again, { did }) {
          const characters = await typeText(env.clock, target, again, text);
          const done = `Typed ${String(characters)} characters`;
          if (!submit) return `${done}.`;
          did(`${done}. Enter was not pressed.`);
          // The page may have changed the form while the text went in.
          const unsure = () => did(`${done}.`);
          const enter = { clock: env.clock, name: 'Enter', writes: true, take: true, unsure };
          await keysTo(target, again, enter, () => target.frame.page().keyboard.press('Enter'));
          return `${done} and pressed Enter.`;
        },
      });
    },
  });

const press = (env: Env) =>
  computerTool(env, {
    name: 'browser_press',
    kind: 'browser',
    description:
      'Presses one key or one chord in the page, such as Enter, Tab, Escape, ArrowDown or Control+A. It goes to the element that has the focus. Copy, cut and paste do not work: use browser_type or browser_extract.',
    input: z.strictObject({
      keys: z
        .string()
        .min(1)
        .max(60)
        .refine((keys) => pageChord(keys) !== null, 'One key or one chord, such as Control+A.'),
    }),
    listed: ACTS,
    target: ({ keys }) => keys,
    async plan({ keys }, ctx) {
      const chord = pageChord(keys);
      if (!chord) throw invalid('Give one key or one chord, such as Control+A.');
      if (usesClipboard(chord)) {
        const { page } = activePage(env, ctx.runId);
        if (env.memories.of(page).filled() && copies(chord))
          throw new KodaError('browser.filled_page_copy');
        throw invalid(
          'The clipboard belongs to the person. Use browser_type to put text into a field, and browser_extract to read the page.',
        );
      }
      const intent =
        chord.key === 'Enter' ? 'enter' : /^(?:Space| )$/.test(chord.key) ? 'click' : 'none';
      const plan = await elementPlan(env, ctx, (page, memory) => focused(page, memory, intent), {
        source: 'browser_press',
        class: 'keyboard',
        name: 'press',
        params: { characters: keys.length },
        intent,
        classified: !moves(chord),
        refuse(target) {
          // A plugin has the focus. A key that only moves can do nothing there but scroll.
          if (!moves(chord)) noFrame(target);
        },
        async act(target, again) {
          const { press: name } = chord;
          const key = { clock: env.clock, name, writes: writes(chord), take: false };
          await keysTo(target, again, key, () => target.frame.page().keyboard.press(name));
          return `Pressed ${chord.press}.`;
        },
      });
      return {
        ...plan,
        target: `${chord.press} · ${plan.target}`,
        binding: [chord.press, plan.binding],
      };
    },
  });

const Options = z.object({ texts: z.array(z.string()) });
const Chosen = z.object({ kept: z.boolean() });

const select = (env: Env) =>
  computerTool(env, {
    name: 'browser_select',
    kind: 'browser',
    description: 'Chooses options of the list with this ref, by their text or their value.',
    input: z.strictObject({ ref: RefSchema, values: z.array(z.string().max(500)).min(1).max(50) }),
    listed: ACTS,
    async plan({ ref, values }, ctx) {
      let chosen: string[] = [];
      const plan = await refPlan(env, ctx, ref, {
        source: 'browser_select',
        class: 'pointer',
        name: 'select',
        params: { ref, count: values.length },
        intent: 'none',
        refuse({ reading }, memory) {
          if (reading.tag !== 'select') throw invalid('This is no list. Click it and its option.');
          if (memory.filled() && reading.secret) throw new KodaError('browser.filled_page_copy');
        },
        texts: () => [...values, ...chosen],
        async act(_target, again) {
          const { handle } = await again();
          // The page can give the same value to another option after the question.
          const now = await askElement(handle, 'options', Options, { values });
          if (!isDeepStrictEqual(now.texts, chosen)) throw new KodaError('browser.stale_ref');
          await handle.selectOption(values, { timeout: STEP_MS });
          // The page heard of it and can have put its own choice back (R5231).
          const { kept } = await askElement(handle, 'chosen', Chosen, { values });
          if (!kept)
            throw invalid(
              'Koda chose it, and the page did not keep the choice. Look at the page with browser_snapshot, or call browser_take_over, so that the person chooses.',
            );
          return `Chose ${String(values.length)} option(s).`;
        },
        async prepare({ handle }) {
          chosen = (await askElement(handle, 'options', Options, { values })).texts;
        },
      });
      return {
        ...plan,
        target: `${values.join(', ').slice(0, 200)} · ${plan.target}`,
        binding: [values, chosen, plan.binding],
      };
    },
  });

/** The tools that touch a page with the pointer or the keyboard. */
export const actTools = (env: Env): AnyToolSpec[] => [
  click(env),
  hover(env),
  type(env),
  press(env),
  select(env),
  scrollTool(env),
];
