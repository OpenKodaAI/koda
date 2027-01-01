import type { ElementHandle, Frame } from 'playwright-core';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import { documentsOf } from '../browser/document-start';
import { askElement, askFrame } from './isolated';
import { pause, STEP_MS } from './limits';
import type { Target } from './target';

/** A frame that does not answer in this time says nothing about the action. */
const ANSWER_MS = 1_000;
/** Longer than any action, for a document that nobody could tell of the end. */
const GUARD_MS = 4 * STEP_MS;
/** How long the word of a document that is gone can take. */
const [LOOKS, LOOK_MS] = [10, 50] as const;

const Armed = z.object({ armed: z.literal(true) });
const End = z.object({
  id: z.number().nullable(),
  caught: z.boolean(),
  refused: z.boolean(),
  down: z.boolean(),
  press: z.boolean(),
});
type End = z.infer<typeof End>;
const Holds = z.object({ holds: z.boolean() });

const stale = () => new KodaError('browser.stale_ref');

export interface Aim {
  clock: Clock;
  by: 'keys' | 'pointer';
  /** The key makes a character, and the browser sends that as an event of its own. */
  writes?: boolean;
  /** What Koda did, for the error that says that it did not arrive. */
  did: string;
  /** Comes before that error. */
  unsure?: () => void;
}

/** No two actions of this Core have the same number, so an old word is none about a new action. */
let count = 0;

/**
 * Work that sends one event of the pointer or of the keyboard to an element (R5182, R5229). The document
 * that was judged records that it came, and only that is a success. The other documents of the page
 * refuse such events meanwhile, but what they say is no proof: a page of a stranger can have a listener
 * before the one of Koda, and it can keep silent.
 */
export async function aimed(
  frame: Frame,
  aim: Aim,
  /** Call `only` right before the event. */
  work: (only: (handle: ElementHandle<unknown>) => Promise<void>) => Promise<void>,
): Promise<void> {
  const page = frame.page();
  const id = (count += 1);
  const input = { ms: GUARD_MS, id, aim: aim.by };
  const arm = (one: Frame) =>
    askFrame(one, 'guard', Armed, { input, timeout: ANSWER_MS }).then(
      () => undefined,
      () => undefined,
    );
  // A frame that comes meanwhile refuses as soon as it has a document.
  const late: Promise<void>[] = [];
  const comes = (one: Frame) => void (one !== frame && late.push(arm(one)));
  page.on('framenavigated', comes);
  await Promise.all(
    page
      .frames()
      .filter((one) => one !== frame)
      .map(arm),
  );
  const failure = await work(async (handle) => {
    await askElement(handle, 'guard', Armed, input);
  }).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  page.off('framenavigated', comes);
  await Promise.all(late);
  const end = (one: Frame) =>
    askFrame(one, 'unguard', End, { timeout: ANSWER_MS }).catch(() => null);
  const others = page.frames().filter((one) => one !== frame);
  const [own, ...ends] = await Promise.all([frame, ...others].map(end));
  // A listener that came before each one of the page refused it, so nobody got anything.
  const refused = [own, ...ends].some((one) => one?.id === id && one.refused);
  if (failure) throw refused ? stale() : failure.error;
  const judged = own?.id === id ? own : null;
  if (judged ? arrived(judged, aim) : await said(aim.clock, frame, id)) return;
  // One document refused it, and no other one can have got a part of it unseen.
  const sure = ends.every((one) => one !== null && (one.refused || !one.caught));
  const stopped = refused && sure && !judged?.down;
  aim.unsure?.();
  throw new KodaError('browser.stale_ref', {
    detail: `${aim.did}, and ${
      stopped
        ? 'it did not reach the element. Koda stopped it, so no part of the page acted on it.'
        : 'the element did not confirm that it got it. Another part of the page can have got it and acted on it.'
    } Look at the page with browser_snapshot before you go on.`,
  });
}

const arrived = ({ down, press }: End, { writes = false }: Aim) => down && (press || !writes);

/** The document that was judged is gone, as after the Enter of a form. It said before what it got. */
async function said(clock: Clock, frame: Frame, id: number): Promise<boolean> {
  const documents = documentsOf(frame.page());
  for (let look = 0; documents && look < LOOKS; look += 1) {
    if (documents.heard(id).has('down')) return true;
    await pause(clock, LOOK_MS);
  }
  return false;
}

/** Sends one key to the element that was judged. `take` gives it the focus first. */
export async function keysTo(
  { frame }: Target,
  again: () => Promise<Target>,
  key: { clock: Clock; name: string; writes: boolean; take: boolean; unsure?: () => void },
  send: () => Promise<void>,
): Promise<void> {
  const { clock, name, writes, take, unsure } = key;
  const did = `Koda pressed ${name}`;
  const aim: Aim = { clock, by: 'keys', writes, did, ...(unsure ? { unsure } : {}) };
  await aimed(frame, aim, async (only) => {
    const now = await again();
    if (now.frame !== frame) throw stale();
    await only(now.handle);
    const { holds } = await askElement(now.handle, 'focus', Holds, { take });
    if (!holds) throw stale();
    await send();
  });
}
