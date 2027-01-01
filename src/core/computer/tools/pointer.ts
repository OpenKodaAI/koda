import type { FileChooser } from 'playwright-core';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import { originOf } from '../facts/domain';
import { aimed } from './guard';
import { askElement } from './isolated';
import { pause, STEP_MS } from './limits';
import { addressOf, type Target } from './target';

/**
 * The pointer acts at a point of the screen, and what lies at the point can belong to another site
 * (R5187). So a frame is no target, the point is looked at when the element is free, and the other
 * documents of the page refuse the press (R5182). The element has to say that the press came (R5229).
 */

/** The element was free a moment before. */
const NOW_MS = 1_500;
const Landing = z.object({ foreign: z.boolean() });
/** The page hears of the scrolling with one picture, and what it changes then is in the next one. */
const PICTURES = 2;
const [LOOKS, LOOK_MS] = [20, 16] as const;
const Drawn = z.object({ pictures: z.int() });

const stale = () => new KodaError('browser.stale_ref');

/** What was judged is the element of this document, and a frame shows another one. */
export function noFrame({ reading }: Target): void {
  if (reading.frame)
    throw new KodaError('tool.invalid_input', {
      detail:
        'This is a frame with a page of its own. Use a ref inside it. When the snapshot shows none, use browser_take_over.',
    });
}

/** The page had the time to answer to the pointer and to the new place (R5234). */
async function drawn(clock: Clock, { handle }: Target): Promise<void> {
  const ask = (begin: boolean) => askElement(handle, 'draws', Drawn, { begin });
  let { pictures } = await ask(true);
  for (let look = 0; pictures < PICTURES && look < LOOKS; look += 1) {
    await pause(clock, LOOK_MS);
    ({ pictures } = await ask(false));
  }
}

/** The last look before the pointer acts. */
async function free(target: Target, again: () => Promise<Target>): Promise<Target> {
  const now = await again();
  if (now.frame !== target.frame) throw stale();
  const { foreign } = await askElement(now.handle, 'landing', Landing);
  if (foreign) throw stale();
  return now;
}

/** Clicks the element that was judged, or nothing. */
export async function clickElement(
  clock: Clock,
  target: Target,
  again: () => Promise<Target>,
): Promise<void> {
  await aimed(target.frame, { clock, by: 'pointer', did: 'Koda clicked' }, async (only) => {
    // Scrolls to it and waits until it is free. The pointer is there already, and with it whatever
    // the page shows for that. Only then the last look.
    await target.handle.click({ trial: true, timeout: STEP_MS });
    await drawn(clock, target);
    const { handle } = await free(target, again);
    await only(handle);
    await handle.click({ timeout: NOW_MS });
  });
}

/** Nothing is pressed, so a frame that comes with the pointer gets no more than a movement. */
export async function hoverElement(target: Target, again: () => Promise<Target>): Promise<void> {
  await target.handle.scrollIntoViewIfNeeded({ timeout: STEP_MS });
  const { handle } = await free(target, again);
  await handle.hover({ timeout: STEP_MS });
}

/** A page can open the choice of a file for another document than the one that was judged. */
export async function sameSite({ frame }: Target, chooser: FileChooser): Promise<void> {
  const owner = await chooser.element().ownerFrame();
  const site = owner && originOf(addressOf(owner));
  if (site === null || site !== originOf(addressOf(frame))) throw stale();
}
