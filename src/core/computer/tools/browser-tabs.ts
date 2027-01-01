import * as z from 'zod';
import type { AnyToolSpec, ToolCtx, ToolResult } from '../../tools';
import { pageFailed } from '../browser/errors';
import { explained } from './explain';
import { STEP_MS } from './limits';
import { whereabouts } from './observe';
import { computerTool, type Env } from './operation';
import { pageResult } from './pages';
import { go, look, LOOKS, navigation, UrlSchema, view } from './view';

const TabsInput = z
  .strictObject({
    op: z.enum(['list', 'open', 'switch', 'close']),
    url: UrlSchema.optional().describe('Only for open.'),
    tab: z
      .string()
      .regex(/^\d{1,4}$/)
      .optional()
      .describe('For switch and close: the number from list.'),
  })
  .refine(({ op, url }) => url === undefined || op === 'open', 'url belongs to op "open".')
  .refine(
    ({ op, tab }) => (tab !== undefined) === (op === 'switch' || op === 'close'),
    'tab belongs to op "switch" and to op "close".',
  );

async function listTabs(env: Env, ctx: ToolCtx): Promise<ToolResult> {
  const front = env.pages.active(ctx.runId)?.id;
  const rows = await Promise.all(
    env.pages.list(ctx.runId).map(async ({ id, page }) => {
      const where = await whereabouts(page, env.memories.of(page));
      return `Tab ${id}${id === front ? ' (in front)' : ''}\n${where}`;
    }),
  );
  return pageResult(env, ctx, 'browser_tabs', rows.join('\n\n') || 'No tab is open.');
}

/** The tabs of a run. */
export const tabsTool = (env: Env): AnyToolSpec =>
  computerTool(env, {
    name: 'browser_tabs',
    kind: 'browser',
    description:
      'Lists, opens, switches and closes your tabs (four at most). The other browser tools use the tab in front.',
    input: TabsInput,
    listed: LOOKS,
    target: ({ op, url, tab }) => [op, url ?? tab ?? ''].join(' ').trim(),
    plan({ op, url, tab }, { runId }) {
      if (op === 'open')
        return Promise.resolve(
          navigation('tab_open', url ?? 'about:blank', async (run) => {
            const page = await env.pages.open(runId);
            env.memories.of(page.page);
            if (url !== undefined)
              return go(env, run, page.id, url, 'browser_tabs').catch((error: unknown) => {
                throw explained(error, `Tab ${page.id} opened and is in front.`);
              });
            return listTabs(env, run.ctx);
          }),
        );
      if (op !== 'list' && !env.pages.list(runId).some(({ id }) => id === tab))
        throw pageFailed('aborted');
      return look(`tab_${op}`, async (run) => {
        if (op === 'close') await env.pages.close(runId, tab ?? '');
        if (op === 'switch') {
          const page = env.pages.activate(runId, tab ?? '');
          if (!page) throw pageFailed('aborted');
          await page.page.bringToFront().catch(() => undefined);
          await page.page
            .waitForLoadState('domcontentloaded', { timeout: STEP_MS })
            .catch(() => undefined);
          return view(env, run, page.id, 'browser_tabs');
        }
        return listTabs(env, run.ctx);
      });
    },
  });
