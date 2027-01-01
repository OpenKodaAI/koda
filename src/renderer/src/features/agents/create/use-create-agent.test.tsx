import { act, renderHook } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readQuery, runCommand, toCoreForm } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, delayReplies, type Harness } from '@/services/data/test-harness';
import { emptyForm } from '../lib/creation';
import { DRAFT_IDLE_MS, useCreateAgent } from './use-create-agent';

const form = {
  ...emptyForm({ seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' }),
  name: 'Drafty',
};
const save = (name: string) =>
  runCommand('agents.saveDraft', { step: 'identity', form: toCoreForm({ ...form, name }) });
const read = () => readQuery('agents.draft', {});
const wrapper = ({ children }: { children: ReactNode }) => (
  <StrictMode>
    <MemoryRouter>{children}</MemoryRouter>
  </StrictMode>
);

let h: Harness;
beforeEach(() => {
  vi.useFakeTimers();
  h = createHarness({ target: 'web', params: 'live=off&seed=empty' });
  setDataLayerForTests(h.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

describe('L10 §4.2: private creation drafts through the data layer', () => {
  it('re-reads a saved, replaced and discarded draft without a feed topic', async () => {
    await vi.advanceTimersByTimeAsync(0);
    expect(await read()).toBeNull();
    const { id } = await save('Drafty');
    expect(await read()).toMatchObject({ id, step: 'identity', form: { name: 'Drafty' } });
    await save('Latest');
    expect((await read())?.form.name).toBe('Latest');
    await runCommand('agents.discardDraft', { id });
    expect(await read()).toBeNull();
  });
  it('starts over: the draft goes, and the empty form is none until it changes', async () => {
    await vi.advanceTimersByTimeAsync(0);
    await save('Yesterday');
    const resume = vi.fn(() => true);
    const page = renderHook(({ value }) => useCreateAgent(value, 'start', resume), {
      wrapper,
      initialProps: { value: form },
    });
    expect(page.result.current.hasDraft).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(page.result.current.hasDraft).toBe(true);

    const next = { form: { ...form, name: '' }, step: 'start' as const };
    await act(async () => expect(await page.result.current.discard(next)).toBe(true));
    page.rerender({ value: next.form });
    await act(async () => vi.advanceTimersByTimeAsync(DRAFT_IDLE_MS + 1));
    expect(page.result.current.hasDraft).toBe(false);
    expect(await read()).toBeNull();

    page.rerender({ value: { ...form, name: 'Today' } });
    await act(async () => vi.advanceTimersByTimeAsync(DRAFT_IDLE_MS + 1));
    expect(page.result.current.hasDraft).toBe(true);
    expect((await read())?.form.name).toBe('Today');
  });
  it('waits for queued writes before reading on re-entry', async () => {
    await vi.advanceTimersByTimeAsync(0);
    const first = save('Drafty');
    const last = save('Latest');
    const pending = read();
    await Promise.all([first, last]);
    expect((await pending)?.form.name).toBe('Latest');
  });
  it('consumes the acknowledged draft when creation races the save reply', async () => {
    h = createHarness({
      target: 'web',
      params: 'live=off&seed=empty',
      client: (core) => delayReplies(core.client, ['agents.saveDraft'], 200),
    });
    setDataLayerForTests(h.layer);
    const ready = {
      ...form,
      role: 'Writer',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5-5',
      instructions: 'Keep replies short and clear for the team.',
    };
    const page = renderHook(({ value }) => useCreateAgent(value, 'review'), {
      wrapper,
      initialProps: { value: form },
    });
    page.rerender({ value: ready });
    await act(async () => vi.advanceTimersByTimeAsync(DRAFT_IDLE_MS + 1));
    expect(h.callsTo('agents.saveDraft')).toHaveLength(1);
    expect(page.result.current.draftSaved).toBe(false);
    const draft = await h.core.client.agents.draft({});
    expect(draft?.form.name).toBe('Drafty');
    await act(async () => {
      const create = page.result.current.create(ready);
      await vi.advanceTimersByTimeAsync(200);
      await create;
    });
    expect(h.callsTo('agents.create')[0]?.input).toMatchObject({ draftId: draft?.id });
    expect(await read()).toBeNull();
  });
  it('does not replace a draft just because the initial effect runs twice', async () => {
    renderHook(() => useCreateAgent(form, 'start'), { wrapper });
    await act(async () => vi.advanceTimersByTimeAsync(DRAFT_IDLE_MS + 1));
    expect(h.callsTo('agents.saveDraft')).toHaveLength(0);
  });
});
