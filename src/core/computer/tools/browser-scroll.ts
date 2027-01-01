import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { AnyToolSpec } from '../../tools';
import { askFrame } from './isolated';
import { STEP_MS } from './limits';
import { computerTool, type Env } from './operation';
import { activePage, afterwards, inPage } from './pages';
import { planOf } from './plan';
import { addressOf, domainOf } from './target';

const SCREENS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const;
const Viewport = z.object({ width: z.number().min(0), height: z.number().min(0) });

export const scrollTool = (env: Env): AnyToolSpec =>
  computerTool(env, {
    name: 'browser_scroll',
    kind: 'browser',
    description: 'Scrolls the page. amount is a number of screens, 1 when you leave it out.',
    input: z.strictObject({
      direction: z.enum(['up', 'down', 'left', 'right']),
      amount: z.number().min(0.1).max(20).default(1),
    }),
    listed: ['computer'],
    target: ({ direction }) => direction,
    plan({ direction, amount }, ctx) {
      const { id, page } = activePage(env, ctx.runId);
      const address = addressOf(page.mainFrame());
      const domain = domainOf(address);
      return Promise.resolve(
        planOf({
          kind: 'browser',
          class: 'pointer',
          name: 'scroll',
          params: { direction, amount },
          target: `${direction} · ${domain ?? 'about:blank'}`,
          ...(domain ? { domain } : {}),
          async perform(run) {
            await inPage(env, run, id, async (at) => {
              if (domainOf(addressOf(at.mainFrame())) !== domain)
                throw new KodaError('browser.stale_ref');
              const { width, height } = await askFrame(at.mainFrame(), 'viewport', Viewport, {
                timeout: STEP_MS,
              });
              const [x, y] = SCREENS[direction];
              run.check();
              // The wheel goes to what is under the pointer.
              await at.mouse.move(width / 2, height / 2);
              await at.mouse.wheel(x * amount * width * 0.9, y * amount * height * 0.9);
            });
            return afterwards(env, run, `Scrolled ${direction}.`, 'browser_scroll');
          },
        }),
      );
    },
  });
