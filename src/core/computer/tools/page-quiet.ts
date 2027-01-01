import type { Frame } from 'playwright-core';
import * as z from 'zod';
import { askFrame } from './isolated';

const Quiet = z.object({ first: z.boolean() });
const ANSWER_MS = 1_000;

/**
 * No script of these documents hears that Koda follows a link: `navigate` tells the address of it, and
 * `beforeunload` tells the moment, also to the frames inside (R5230). False when a listener of the page
 * can have come before that of Koda. `ms` 0 ends it.
 */
export async function quieted(frame: Frame, ms: number): Promise<boolean> {
  const inside = (one: Frame): Frame[] => [one, ...one.childFrames().flatMap(inside)];
  const all = await Promise.all(
    inside(frame).map((one) =>
      askFrame(one, 'quiet', Quiet, { input: { ms }, timeout: ANSWER_MS }).then(
        ({ first }) => first,
        () => false,
      ),
    ),
  );
  return all.every((first) => first);
}
