import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** The tools and the clipboard, which is the one of the person when a window is open. Real Chromium. */
const executable = installedChromium();

describe.skipIf(executable === null)('no tool uses the clipboard', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());

  it('L23 §5.9: what one agent selects reaches no other agent and no program', async () => {
    w.sites['one.test/'] = '<input aria-label=From value="copied-by-agent-one">';
    w.sites['two.test/'] = '<input aria-label=To>';
    const one = await w.call('browser_open', { url: 'http://one.test/' }, 1);
    const two = await w.call('browser_open', { url: 'http://two.test/' }, 2);
    await w.call('browser_click', { ref: refOf(one, 'From') }, 1);
    await w.call('browser_click', { ref: refOf(two, 'To') }, 2);
    await w.call('browser_press', { keys: 'Control+A' }, 1);
    for (const [keys, run] of [
      ['Control+C', 1],
      ['Control+X', 1],
      ['Shift+Delete', 1],
      ['Control+V', 2],
      ['Shift+Insert', 2],
      ['Control+Shift+V', 2],
    ] as const)
      await expect(w.call('browser_press', { keys }, run)).rejects.toMatchObject({
        code: 'tool.invalid_input',
        detail: expect.stringMatching(/browser_type .* browser_extract/) as unknown,
      });
    const read = (run: number) => w.call('browser_snapshot', {}, run);
    expect(await read(1)).toContain('copied-by-agent-one');
    expect(await read(2)).not.toContain('copied');
  });
});
