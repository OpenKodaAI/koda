import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';
import { MEETING_DIR, startCore, startServer, type FlowCore, type FlowServer } from './core';
import { chatWithApproval, codeChanges, integrations, settings, tasks } from './flows';

/** The core flows against a real headless Core (L28 §5.1, `pnpm e2e:core-flows`). */

const test = base.extend<{ core: FlowCore }, { server: FlowServer; workerCore: FlowCore }>({
  server: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the names of the fixtures here
    async ({}, use) => {
      const server = await startServer();
      await use(server);
      await server.close();
    },
    { scope: 'worker', timeout: 120_000 },
  ],
  workerCore: [
    async ({ server }, use) => {
      const core = await startCore(server);
      await use(core);
      await core.close();
    },
    { scope: 'worker', timeout: 120_000 },
  ],
  core: async ({ server, workerCore }, use) => {
    server.serve(workerCore);
    await use(workerCore);
  },
  baseURL: async ({ server }, use) => use(server.origin),
});

const FLOWS = { chatWithApproval, tasks, integrations, codeChanges, settings };
for (const [name, flow] of Object.entries(FLOWS))
  test(`L28 AC 4: @core-flow ${name}`, async ({ page, core }) => flow(page, core));

/**
 * The page learns what the Core did on its own from the change feed. This Core does its work and
 * leaves the record of one topic out, and then the same flow has to fail. What the person changed
 * is in the answer of the command, so a flow without a part of the Core would pass here.
 */
test('L28 AC 4: @core-flow a flow fails when the Core leaves its record out of the feed', async ({
  page,
  server,
}) => {
  const silent = await startCore(server, 'feed.guardrails:drop');
  try {
    server.serve(silent);
    await expect(chatWithApproval(page, silent)).rejects.toThrow(/Allow write_file\?/);
    // The Core did its part: it asks, and it wrote no record of it.
    const asked = "select tool_name, state from approvals where tool_name = 'write_file'";
    expect(silent.rows(asked)).toEqual([{ tool_name: 'write_file', state: 'pending' }]);
    const told = "select count(*) as n from change_feed where topic = 'guardrails'";
    expect(silent.rows(told)).toEqual([{ n: 0 }]);
  } finally {
    await silent.close();
  }
});

/** Each side waits for the other one, so the two can only pass at the same time. */
const SIDES = ['first', 'second'] as const;
for (const side of SIDES)
  test.describe(`the ${side} worker`, () => {
    test('L28 AC 21: @core-flow two workers run at the same time, each with its own Core', async ({
      page,
      core,
      baseURL,
    }) => {
      const meeting = process.env[MEETING_DIR] ?? '';
      const at = (name: string) => join(meeting, `${name}.json`);
      await page.goto('/?core=attach&lang=en#/chat');
      await expect(page.getByRole('main')).toBeVisible({ timeout: 60_000 });
      const own = { worker: process.pid, page: baseURL, core: core.port, data: core.dirs.data };
      await writeFile(at(side), JSON.stringify(own));
      const other = at(side === 'first' ? 'second' : 'first');
      await expect.poll(() => existsSync(other), { timeout: 90_000 }).toBe(true);
      const met = JSON.parse(await readFile(other, 'utf8')) as typeof own;
      for (const key of ['worker', 'page', 'core', 'data'] as const)
        expect(met[key], key).not.toEqual(own[key]);
      // The page of this side still talks to its Core.
      await page.goto('/?core=attach&lang=en#/settings/appearance');
      await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();
    });
  });
