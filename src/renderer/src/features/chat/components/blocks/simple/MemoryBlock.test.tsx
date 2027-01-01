import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import type { BlockOf } from '../types';
import { MemoryBlock } from './MemoryBlock';

initI18n({}, 'en');
let h: Harness;
const agentId = fixtureId('agt', 'nova');
const draft = {
  agentId,
  scope: 'agent' as const,
  kind: 'fact' as const,
  title: 'Standard',
  content: 'The original value',
};
beforeEach(() => {
  h = createHarness({ params: 'live=off', target: 'web' });
});
afterEach(() => {
  h.layer.dispose();
  h.core.dispose();
});
function renderMemory(block: Omit<BlockOf<'memory'>, 'type' | 'text'>) {
  return render(
    <DataLayerProvider layer={h.layer}>
      <MemoryRouter>
        <MemoryBlock block={{ type: 'memory', text: draft.title, ...block }} />
      </MemoryRouter>
    </DataLayerProvider>,
  );
}
const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
describe('L11 §5.8: live memory cards', () => {
  it('refreshes after a real removal, lets the person recreate the text and keeps the historical id forgotten', async () => {
    const {
      value: { id },
    } = await h.client.memory.create(draft);
    const row = renderMemory({ memoryId: id, status: 'saved' });
    await click('Undo');
    expect(await screen.findByText(draft.content)).toBeVisible();
    expect(h.callsTo('memory.delete')).toHaveLength(0);
    await click('Forget memory');
    await screen.findByText('Removed from memory');
    expect(h.callsTo('memory.delete')[0]?.input).toMatchObject({ ids: [id] });
    await expect(h.client.memory.get({ id })).rejects.toMatchObject({ code: 'memory.not_found' });
    await click('Save again');
    await waitFor(() => expect(h.callsTo('memory.create').at(-1)?.input).toMatchObject(draft));
    expect(await screen.findByText('Saved to memory')).toBeVisible();
    const { items } = await h.client.memory.list({ agentId });
    expect(items[0]).toMatchObject(draft);
    expect(items[0]!.id).not.toBe(id);
    row.unmount();
    renderMemory({ memoryId: id, status: 'saved' });
    expect(await screen.findByText('Removed from memory')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save again' })).toBeNull();
  });
  it('restores the previous revision on an update and can redo the saved change without deleting', async () => {
    const {
      value: { id },
    } = await h.client.memory.create(draft);
    await h.client.memory.update({ id, patch: { content: 'The updated value' } });
    renderMemory({ memoryId: id, status: 'updated' });
    expect(await screen.findByText('Memory updated')).toBeVisible();
    await click('Undo');
    await click('Restore previous version');
    await waitFor(async () =>
      expect((await h.client.memory.get({ id })).content).toBe(draft.content),
    );
    await click('Redo');
    await click('Restore previous version');
    await waitFor(async () =>
      expect((await h.client.memory.get({ id })).content).toBe('The updated value'),
    );
    expect(h.callsTo('memory.delete')).toHaveLength(0);
    expect(h.callsTo('memory.restoreRevision').map((call) => call.input)).toMatchObject([
      { id, rev: 1 },
      { id, rev: 2 },
    ]);
  });
  it('closes a delete confirmation when a concurrent edit changes the reviewed version', async () => {
    const {
      value: { id },
    } = await h.client.memory.create(draft);
    renderMemory({ memoryId: id, status: 'saved' });
    await click('Undo');
    expect(await screen.findByText(draft.content)).toBeVisible();
    await h.core.connect().memory.update({ id, patch: { content: 'A later edit' } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.callsTo('memory.delete')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
  it('reflects a deletion in another window without offering to recreate the entry', async () => {
    const {
      value: { id },
    } = await h.client.memory.create(draft);
    renderMemory({ memoryId: id, status: 'saved' });
    await screen.findByRole('button', { name: 'Undo' });
    await h.core.connect().memory.delete({ ids: [id] });
    expect(await screen.findByText('Removed from memory')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('never removes a different memory based on a stale title or missing identifier', async () => {
    const {
      value: { id },
    } = await h.client.memory.create({ ...draft, title: 'Another entry' });
    renderMemory({ memoryId: id, status: 'saved', warning: 'memory.pin_limit' });
    expect(await screen.findByText('Not pinned because all 20 slots are in use.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'View memory' })).toHaveAttribute(
      'href',
      '/agents/nova?section=memory&entry=' + id,
    );
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(h.callsTo('memory.delete')).toHaveLength(0);
  });
  it('offers review for a pending write and no local undo for incomplete historical references', () => {
    renderMemory({ status: 'pending', approvalId: fixtureId('apr', 'pending') });
    expect(screen.getByText('Approval required')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Review approval' })).toHaveAttribute('href', '/inbox');
    renderMemory({});
    renderMemory({ status: 'rejected' });
    expect(screen.getByText('Memory rejected')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
