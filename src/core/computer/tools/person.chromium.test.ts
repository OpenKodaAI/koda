import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { actor } from '../browser/chromium-fixture';
import { toolWorld, type ToolWorld } from './browser-fixture';

/** The page asks while the person has it, in a browser without a window (R5225). Real Chromium. */
const executable = installedChromium();
const { runId: RUN } = actor(1);

describe.skipIf(executable === null)('a page that asks the person', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());
  const { of, answer } = {
    of: () => w.memories.questions.of(RUN),
    answer: (id: string, accept: boolean, text?: string) =>
      w.memories.questions.answer(RUN, { id, accept, text }),
  };
  const open = (body: string) => {
    w.sites['shop.test/'] = body;
    return w.call('browser_open', { url: 'http://shop.test/' });
  };
  /** The person clicks the button, and `then` is what they do next. */
  const person = async (then: () => Promise<void>) => {
    w.state.takeOver = async () => {
      const box = await w.page().locator('button').boundingBox();
      if (!box) throw new Error('no button');
      const click = w.page().mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await then();
      await click;
      return { takenOverMs: 5_000 };
    };
    return w.call('browser_take_over', { reason: 'Please', kind: 'other' });
  };
  const asked = async () => {
    await vi.waitFor(() => expect(of().dialog).not.toBeNull());
    const { dialog } = of();
    if (!dialog) throw new Error('no dialog');
    return dialog;
  };

  it.each([
    [true, 'deleted'],
    [false, 'kept'],
  ])('the person answers a confirm with %s', async (accept, title) => {
    await open(
      `<button onclick="document.title = confirm('Delete the draft?') ? 'deleted' : 'kept'">Delete</button>`,
    );
    const text = await person(async () => {
      const dialog = await asked();
      expect(dialog).toMatchObject({ kind: 'confirm', text: 'Delete the draft?' });
      await answer(dialog.id, accept);
    });
    expect(await w.page().title()).toBe(title);
    // It was no question for the model.
    expect(text).not.toContain('dialog');
  });

  it('a prompt shows its first text and takes another one', async () => {
    await open(`<button onclick="document.title = prompt('Name?', 'Ada')">Ask</button>`);
    await person(async () => {
      const dialog = await asked();
      expect(dialog).toMatchObject({ kind: 'prompt', defaultText: 'Ada' });
      await answer(dialog.id, true, 'Grace');
    });
    expect(await w.page().title()).toBe('Grace');
  });

  it('the end of the take-over says no, and the next dialog is one for the model again', async () => {
    await open(
      `<button onclick="setTimeout(() => { document.title = String(confirm('Sure?')) })">Ask</button>`,
    );
    await person(async () => void (await asked()));
    await vi.waitFor(async () => expect(await w.page().title()).toBe('false'));
    expect(of()).toEqual({ dialog: null, fileRefused: false });
    await w.page().evaluate(`alert('for the model')`);
    expect(await w.call('browser_snapshot')).toContain('for the model');
  });

  it('a window that the page opens meanwhile asks the person too', async () => {
    w.sites['shop.test/pop'] =
      `<script>setTimeout(() => { document.title = String(confirm('Pop?')) }, 300)</script>`;
    await open(`<button onclick="window.open('/pop')">Open</button>`);
    await person(async () => {
      const dialog = await asked();
      expect(dialog.text).toBe('Pop?');
      await answer(dialog.id, true);
    });
    await vi.waitFor(async () => expect(await w.page().title()).toBe('true'));
  });

  it('a choice of a file gives none, and the view can say so', async () => {
    await open(
      `<input type=file id=f onchange="document.title='got'"><button onclick="f.click()">Pick</button>`,
    );
    await person(() => vi.waitFor(() => expect(of().fileRefused).toBe(true)));
    expect(await w.page().title()).not.toBe('got');
  });

  it('with a window the dialog stays in it, and the setting has no say', async () => {
    w.state.headless = false;
    await open(
      `<button onclick="setTimeout(() => { document.title = String(confirm('Sure?')) })">Ask</button>`,
    );
    await person(async () => {
      await w.page().waitForEvent('dialog');
      expect(of().dialog).toBeNull();
    });
    await vi.waitFor(async () => expect(await w.page().title()).toBe('false'));
  });
});
