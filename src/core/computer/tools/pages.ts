import type { Page } from 'playwright-core';
import { KodaError } from '../../kernel';
import type { ToolCtx, ToolResult } from '../../tools';
import { documentsOf } from '../browser/document-start';
import type { RunPage } from '../browser/ports';
import { pageFailed } from '../browser/errors';
import { classifyTarget } from '../facts/classify';
import { originOf } from '../facts/domain';
import { sameTarget } from '../facts/target';
import type { ComputerActionClass } from '@koda/contracts/views/computer';
import { explained } from './explain';
import { ACTION_MS, STEP_MS, within } from './limits';
import { dialogNotes, takeSnapshot, whereabouts, type Reader } from './observe';
import type { Env } from './operation';
import type { PageMemory } from './page-memory';
import { noFrame } from './pointer';
import { planOf, type Performing, type Plan } from './plan';
import { addressOf, byRef, domainOf, type Intent, type Target } from './target';

/** The page of the run that is in front, or the error that says how to get one. */
export function activePage(env: Env, runId: string): RunPage {
  const page = env.pages.active(runId);
  if (!page) throw pageFailed('aborted');
  return page;
}

export const readerOf = (env: Env): Reader => ({
  memories: env.memories,
  redact: (text) => env.redactor.redact(text).text,
  markdown: env.markdown,
});

/** Work on one page of the run: with a limit, with Stop, and with the errors of the engine. */
export function inPage<T>(
  env: Env,
  { ctx, step }: Pick<Performing, 'ctx' | 'step'>,
  pageId: string,
  work: (page: Page, memory: PageMemory) => Promise<T>,
  ms = ACTION_MS,
): Promise<T> {
  return env.pages.during(ctx.runId, pageId, (page) =>
    within(env.clock, ms, [ctx.signal, step.signal], () => work(page, env.memories.of(page))),
  );
}

/** What a page says is data, and the envelope names the page. The session holds the taint. */
export function pageResult(env: Env, ctx: ToolCtx, source: string, text: string): ToolResult {
  const page = env.pages.active(ctx.runId)?.page;
  return {
    output: null,
    text,
    untrusted: { source, origin: page ? originOf(page.url()) : null, ownerRecorded: true },
  };
}

/** The page after an action: what it asked, where it is, and whether another tab is in front. */
export const afterwards = (
  env: Env,
  run: Performing,
  done: string,
  source: string,
): Promise<ToolResult> =>
  outcome(env, run, done, source).catch((error: unknown) => {
    throw explained(error, done);
  });

async function outcome(
  env: Env,
  run: Performing,
  done: string,
  source: string,
): Promise<ToolResult> {
  const { runId } = run.ctx;
  const front = env.pages.active(runId);
  if (!front) return { output: null, text: `${done}\nThe page closed. No tab is open.` };
  const text = await inPage(env, run, front.id, async (page, memory) => {
    // What the action sent the page to is what the model has to hear of (R5233).
    const leaving = documentsOf(page)?.leaving();
    if (leaving) await within(env.clock, STEP_MS, [], () => leaving).catch(() => undefined);
    await page.waitForLoadState('domcontentloaded', { timeout: STEP_MS }).catch(() => undefined);
    const tabs = env.pages.list(runId);
    const lines = [done, dialogNotes(memory).trimEnd(), await whereabouts(page, memory)];
    if (tabs.length > 1) lines.push(`Tab ${front.id} of ${String(tabs.length)} tabs is in front.`);
    lines.push(
      (await memory.current())
        ? 'The refs of the last snapshot still work. Call browser_snapshot to see what changed.'
        : 'The page is new. Call browser_snapshot to get its refs.',
    );
    return lines.filter((line) => line !== '').join('\n');
  });
  return pageResult(env, run.ctx, source, text);
}

/** The person was asked about an element that is not there any more (R4449). */
export const changedView =
  (env: Env, source: string) =>
  async (
    run: Performing,
    said = 'the element or its page changed after the question. Nothing was done.',
  ): Promise<ToolResult> => {
    const { id } = activePage(env, run.ctx.runId);
    const text = await inPage(env, run, id, async (page, memory) =>
      [
        `Error browser.stale_ref: ${said} This is the page now:`,
        await whereabouts(page, memory),
        await takeSnapshot(readerOf(env), page),
      ].join('\n'),
    );
    return { ...pageResult(env, run.ctx, source, text), isError: true };
  };

const host = (address: string) => {
  try {
    return new URL(address).host || address.slice(0, 100);
  } catch {
    return address.slice(0, 100);
  }
};

/** `"Place order" (button) · shop.test`. A frame of another site names both. */
export function shownTarget({ facts, frame }: Target): string {
  const top = host(addressOf(frame.page().mainFrame()));
  const own = host(facts.frameUrl);
  const name = facts.name === '' ? facts.role : `"${facts.name.slice(0, 200)}" (${facts.role})`;
  return own === top ? `${name} · ${own}` : `${name} · ${own} · ${top}`;
}

export interface ElementAction {
  source: string;
  class: ComputerActionClass;
  name: string;
  params?: Record<string, unknown>;
  intent: Intent;
  /** False for an action that starts nothing, such as moving over an element. */
  classified?: boolean;
  /** More text that belongs to the action: the options that it chooses. */
  texts?: (target: Target) => string[];
  /** Reads what `texts` needs. */
  prepare?: (target: Target) => Promise<void>;
  /** Before the question: refuses what this action cannot do. */
  refuse?: (target: Target, memory: PageMemory) => void;
  /** Longer than an action of a page, for a transfer. */
  ms?: number;
  /** `again` reads the element once more and refuses another one. Call it right before the act. */
  act: (target: Target, again: () => Promise<Target>, run: Acting) => Promise<string>;
}

interface Acting extends Performing {
  /** A part is done. An error after it says so. */
  did(what: string): void;
}

/**
 * An action on the element of a reference. The element is read before the question, at the start of
 * the action and right before the act. All three have to be the same (R4449).
 */
export async function elementPlan(
  env: Env,
  ctx: ToolCtx,
  find: (page: Page, memory: PageMemory) => Promise<Target>,
  action: ElementAction,
): Promise<Plan> {
  const { id, page } = activePage(env, ctx.runId);
  const memory = env.memories.of(page);
  const before = await env.pages.during(ctx.runId, id, () => find(page, memory));
  action.refuse?.(before, memory);
  await action.prepare?.(before);
  const { facts } = before;
  const texts = [...facts.texts, ...(action.texts?.(before) ?? [])];
  const { escalation, unnamed } =
    action.classified === false
      ? { escalation: [], unnamed: false }
      : classifyTarget({ ...facts, texts });
  const domain = domainOf(facts.frameUrl);
  return planOf({
    kind: 'browser',
    class: action.class,
    name: action.name,
    params: action.params ?? {},
    target: shownTarget(before),
    binding: [action.name, action.params ?? {}, id, facts],
    ...(domain ? { domain } : {}),
    escalation,
    unnamed,
    changed: changedView(env, action.source),
    async perform(run) {
      let part = '';
      const did = (what: string) => (part = what);
      const done = await inPage(
        env,
        run,
        id,
        async () => {
          const again = async () => {
            if (env.pages.active(ctx.runId)?.id !== id) throw new KodaError('browser.stale_ref');
            const now = await find(page, memory);
            if (!sameTarget(facts, now.facts)) throw new KodaError('browser.stale_ref');
            return now;
          };
          const target = await again();
          action.refuse?.(target, memory);
          await run.step.checkpoint();
          return action.act(
            target,
            async () => {
              const now = await again();
              run.check();
              return now;
            },
            { ...run, did },
          );
        },
        action.ms,
      ).catch((error: unknown) => {
        throw part === '' ? error : explained(error, part);
      });
      return afterwards(env, run, done, action.source);
    },
  });
}

export const refPlan = (env: Env, ctx: ToolCtx, ref: string, action: ElementAction) =>
  elementPlan(env, ctx, (page, memory) => byRef(page, memory, ref, action.intent), {
    ...action,
    refuse(target, memory) {
      noFrame(target);
      action.refuse?.(target, memory);
    },
  });
