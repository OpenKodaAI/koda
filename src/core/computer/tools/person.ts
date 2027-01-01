import type { Page } from 'playwright-core';
import * as z from 'zod';
import type { AnyToolSpec } from '../../tools';
import { originOf } from '../facts/domain';
import { computerTool, type Env } from './operation';
import { takeSnapshot, whereabouts } from './observe';
import { activePage, inPage, pageResult, readerOf } from './pages';
import { planOf } from './plan';

/** Why the person is needed. The card has a text in each language for each of them. */
export const TAKEOVER_KINDS = ['captcha', 'sign_in', 'passkey', 'payment', 'other'] as const;

export const personTool = (env: Env): AnyToolSpec =>
  computerTool(env, {
    name: 'browser_take_over',
    kind: 'browser',
    description:
      'Gives the page to the person and waits until they are done: for a CAPTCHA, a sign-in, a passkey or a payment. Say in reason what they should do. Returns the page as they left it. You cannot use the page meanwhile.',
    input: z.strictObject({
      reason: z.string().trim().min(1).max(500),
      kind: z.enum(TAKEOVER_KINDS).default('other'),
    }),
    listed: [],
    target: ({ kind }) => kind,
    plan({ reason, kind }, { runId }) {
      const { page } = activePage(env, runId);
      // The address without what can hold a key. The card and the session log show it.
      const origin = originOf(page.url());
      const url = origin === null ? undefined : `${origin}${new URL(page.url()).pathname}`;
      return Promise.resolve(
        planOf({
          kind: 'browser',
          class: 'takeover',
          name: 'take_over',
          params: { kind },
          target: origin ?? 'about:blank',
          async wait(ctx, id) {
            const safe = (text: string, max: number) =>
              env.redactor.redact(env.memories.of(page).scrub(text)).text.slice(0, max);
            const person = { runId, window: !env.headless(runId) };
            const give = (tab: Page) => env.memories.of(tab).person(person);
            // A window that a page of the run opens meanwhile, such as one for a sign-in.
            const comes = (tab: Page) => {
              void tab
                .opener()
                .then(
                  (from) =>
                    from && has && env.pages.list(runId).some((p) => p.page === from) && give(tab),
                )
                .catch(() => undefined);
            };
            let has = true;
            for (const { page: tab } of env.pages.list(runId)) give(tab);
            page.context().on('page', comes);
            if (person.window) await page.bringToFront().catch(() => undefined);
            try {
              const { takenOverMs } = await env.sessions.takeOver(id, {
                reasonKey: `computer.takeover.${kind}`,
                reason: safe(reason, 500),
                ...(url ? { url: safe(url, 2_000) } : {}),
                signal: ctx.signal,
              });
              return `The person is done after ${String(Math.round(takenOverMs / 1_000))} seconds.`;
            } finally {
              has = false;
              page.context().off('page', comes);
              for (const { page: tab } of env.pages.list(runId)) env.memories.of(tab).person(null);
              env.memories.questions.end(runId);
            }
          },
          async perform(run) {
            const { id } = activePage(env, runId);
            const text = await inPage(env, run, id, async (at, memory) =>
              [await whereabouts(at, memory), await takeSnapshot(readerOf(env), at)].join('\n'),
            );
            return pageResult(env, run.ctx, 'browser_take_over', text);
          },
        }),
      );
    },
  });
