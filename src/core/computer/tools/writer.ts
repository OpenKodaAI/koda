import type { ElementHandle } from 'playwright-core';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import { pageFailed } from '../browser/errors';
import type { Inserted } from './in-page-act';
import type { Written } from './in-page-write';
import { askElement, askFrame } from './isolated';
import { pause } from './limits';
import type { Target } from './target';

const Result: z.ZodType<Written> = z.union([
  z.object({ done: z.literal(true), characters: z.int().min(0) }),
  z.object({ done: z.literal(false), why: z.literal('partial'), left: z.boolean() }),
  z.object({
    done: z.literal(false),
    why: z.enum(['gone', 'origin', 'kind', 'hidden', 'frozen', 'refused', 'emptied', 'restored']),
  }),
]);

const Insertion: z.ZodType<Inserted> = z.union([
  z.object({ done: z.literal(true), before: z.string() }),
  z.object({ done: z.literal(false), why: z.enum(['gone', 'refused']) }),
]);

const invalid = (detail: string) => new KodaError('tool.invalid_input', { detail });
/** The page heard of the text and did something else with it (R5231). */
const untaken = (now: string) =>
  invalid(
    `The page did not keep the text. ${now} Look at the page with browser_snapshot before you go on. When the text is not there, call browser_take_over, so that the person writes it.`,
  );
const refusal = (written: Exclude<Written, { done: true }>): KodaError => {
  const { why } = written;
  if (why === 'partial')
    return invalid(
      `This field does not take the whole value, so it is not filled. ${
        written.left
          ? 'A part of it is still in the page, because the page did not let it go.'
          : 'No part of it is in the page.'
      } Call browser_take_over, so that the person fills it.`,
    );
  if (why === 'gone') return new KodaError('browser.stale_ref');
  if (why === 'origin') return new KodaError('browser.credential_origin_mismatch');
  if (why === 'hidden') return pageFailed('timeout');
  if (why === 'frozen') return invalid('This field is disabled or cannot be changed.');
  if (why === 'refused') return invalid('This field does not take such a text.');
  if (why === 'emptied') return untaken('The field is empty now.');
  if (why === 'restored') return untaken('The field has what it had before.');
  return invalid('This is no text field.');
};

/**
 * Puts text into a field without the keyboard (R5181). `secret` is for a value of the vault: the
 * origin that was checked, and the part of the entry. Returns how many characters the field took.
 */
export async function writeText(
  handle: ElementHandle<unknown>,
  text: string,
  secret: { origin: string; field: string } | null = null,
): Promise<number> {
  const { origin = null, field = null } = secret ?? {};
  const written = await askElement(handle, 'write', Result, { text, origin, field });
  if (!written.done) throw refusal(written);
  return written.characters;
}

const Holding = z.object({ text: z.string().nullable(), part: z.boolean() });
/** An editor that draws by itself can do it a moment later. */
const [LOOKS, LOOK_MS] = [20, 50] as const;

/** An editor splits a text into blocks and puts signs of no width into it. */
const signs = (text: string) => text.normalize('NFC').replace(/[\s\p{Cf}]+/gu, '');

/** What the editor shows is the proof. That the page got an event says nothing about the text. */
async function takes(clock: Clock, { frame }: Target, text: string, before: string | null) {
  const wanted = signs(text);
  let now: string | null = null;
  for (let look = 0; look < LOOKS; look += 1) {
    const { text: shown, part } = await askFrame(frame, 'holding', Holding, { timeout: 1_000 });
    now = shown === null ? null : signs(shown);
    if (now !== null && (now === wanted || (part && wanted !== '' && now.includes(wanted)))) return;
    await pause(clock, LOOK_MS);
  }
  if (now === null) throw untaken('The editor is not there any more.');
  throw untaken(
    now === before ? 'The editor has what it had before.' : 'The editor has another text now.',
  );
}

/** Puts text into a field, or into an editor, which has no value of its own. */
export async function typeText(
  clock: Clock,
  target: Target,
  again: () => Promise<Target>,
  text: string,
): Promise<number> {
  if (!target.reading.editor) return writeText((await again()).handle, text);
  const inserted = await askElement((await again()).handle, 'insert', Insertion, { text });
  if (!inserted.done) throw refusal({ done: false, why: inserted.why });
  await takes(clock, target, text, signs(inserted.before));
  return text.length;
}
