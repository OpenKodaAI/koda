import { fireEvent, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { InputOf } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { mockUlid } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import { tasksFeature } from '.';
import { TasksPage } from './components/TasksPage';
import { useTasksView } from './store/view-store';
import { WorkflowPage } from './workflow/components/WorkflowPage';

beforeAll(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterAll(() => vi.useRealTimers());
beforeEach(() => initI18n({ tasks: tasksFeature.locales! }, 'en'));
afterEach(() => {
  setDataLayerForTests(undefined);
  useTasksView.setState({ newTaskOpen: false });
});

const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const held = (element: HTMLElement) => element.closest('[inert]') !== null;

describe('the workflow editor', () => {
  const open = (tab: string) =>
    mountScreen(<WorkflowPage />, { at: `/tasks/workflow?tab=${tab}`, route: '/tasks/workflow' });

  it('adds a label once when Enter is pressed twice, and takes no text meanwhile', async () => {
    const harness = await open('labels');
    fireEvent.click(screen.getByRole('button', { name: 'New label' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    type(name, 'fresh');
    fireEvent.submit(name.closest('form')!);
    fireEvent.submit(name.closest('form')!);
    expect(held(name)).toBe(true);
    await advance(1_000);
    expect(harness.callsTo('workflow.addLabel')).toHaveLength(1);
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  });

  const menuOf = (row: string) =>
    document.querySelector<HTMLElement>(`[data-row-id="${row}"] [data-row-menu]`)!;
  const edit = async (row: string) => {
    fireEvent.keyDown(menuOf(row), { key: 'Enter' });
    await advance(300);
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit/ }));
    await advance(300);
  };
  const nameField = () => screen.getByRole('textbox', { name: /^Name/ });

  it.each([
    ['labels', 'workflow.updateLabel'],
    ['statuses', 'workflow.updateState'],
  ])('R4747: a save of %s that answers late closes no other editor', async (tab, path) => {
    let answer: (value: unknown) => void = () => undefined;
    const harness = await mountScreen(<WorkflowPage />, {
      at: `/tasks/workflow?tab=${tab}`,
      route: '/tasks/workflow',
      instead: { [path]: () => new Promise((resolve) => (answer = resolve)) },
    });
    const workflow = await harness.core.client.workflow.get({});
    const rows =
      tab === 'labels'
        ? workflow.labels
        : workflow.states.filter((state) => state.category !== 'needs-you');
    const [first, second] = [rows[0]!.id, rows[1]!.id];
    await edit(first);
    type(nameField(), 'renamed');
    fireEvent.submit(nameField().closest('form')!);
    await advance(100);
    await edit(second);
    type(nameField(), 'typed meanwhile');
    answer({ value: workflow, changeSeq: 1 });
    await advance(500);
    expect(nameField()).toHaveValue('typed meanwhile');
  });

  it('R4747: a search does not close the label that is being edited', async () => {
    const harness = await open('labels');
    const { labels } = await harness.core.client.workflow.get({});
    await edit(labels[0]!.id);
    type(nameField(), 'half a na');
    type(screen.getByRole('searchbox'), 'zzz nothing');
    expect(nameField()).toHaveValue('half a na');
  });

  it('sends only what was changed of a state', async () => {
    const harness = await open('statuses');
    fireEvent.click(screen.getAllByRole('button', { name: /^Add a state/ })[0]!);
    const field = (name: RegExp) => screen.getByRole('textbox', { name });
    type(field(/^Name/), 'Parked');
    fireEvent.submit(field(/^Name/).closest('form')!);
    await advance(1_000);
    const { states } = await harness.core.client.workflow.get({});
    const parked = states.find((state) => state.name === 'Parked')!;
    fireEvent.keyDown(
      within(document.querySelector<HTMLElement>(`[data-row-id="${parked.id}"]`)!)
        .getAllByRole('button')
        .at(-1)!,
      { key: 'Enter' },
    );
    await advance(300);
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit/ }));
    await advance(300);
    await harness.core.client.workflow.updateState({
      id: parked.id,
      hue: 145,
      description: 'Theirs',
      idempotencyKey: mockUlid(7_001),
    } as InputOf<'workflow.updateState'>);
    await advance(1_000);
    type(field(/^Name/), 'On hold');
    fireEvent.submit(field(/^Name/).closest('form')!);
    await advance(1_000);
    const after = await harness.core.client.workflow.get({});
    expect(after.states.find((state) => state.id === parked.id)).toMatchObject({
      name: 'On hold',
      hue: 145,
      description: 'Theirs',
    });
  });
});

describe('the forms of a task', () => {
  const open = (at: string, options: MountOptions = {}) =>
    mountScreen(<TasksPage />, { at, route: '/tasks/:taskId?', ...options });

  it('holds a new task while it is made, and gives it back when it was refused', async () => {
    await open('/tasks', {
      refusal: (path) => (path === 'tasks.create' ? new KodaError('core.internal') : undefined),
    });
    useTasksView.setState({ newTaskOpen: true });
    await advance(500);
    const dialog = screen.getByRole('dialog');
    const title = within(dialog).getByLabelText('Title');
    type(title, 'Write it down');
    fireEvent.submit(title.closest('form')!);
    expect(held(title)).toBe(true);
    await advance(500);
    expect(held(title)).toBe(false);
    expect(title).toHaveValue('Write it down');
  });

  it('adds a link and a step once when Enter is pressed twice', async () => {
    const harness = await open('/tasks/task-1');
    const drawer = screen.getByRole('dialog');
    const step = within(drawer).getByLabelText('Add a subtask');
    type(step, 'Only once');
    fireEvent.submit(step.closest('form')!);
    fireEvent.submit(step.closest('form')!);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add a link' }));
    const address = within(drawer).getByLabelText('Web address');
    type(address, 'https://example.test/a');
    fireEvent.submit(address.closest('form')!);
    fireEvent.submit(address.closest('form')!);
    await advance(1_000);
    expect(harness.callsTo('tasks.addSubtask')).toHaveLength(1);
    expect(harness.callsTo('tasks.addLink')).toHaveLength(1);
  });

  it('renames a step once with Enter and the blur that follows', async () => {
    const harness = await open('/tasks/task-1');
    const drawer = screen.getByRole('dialog');
    const row = within(drawer).getAllByRole('checkbox')[0]!.closest('li')!;
    fireEvent.keyDown(within(row).getByRole('button'), { key: 'Enter' });
    await advance(300);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    await advance(300);
    const field = within(drawer).getByRole('textbox', { name: /^Rename/ });
    type(field, 'Another name');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('readonly');
    fireEvent.blur(field);
    await advance(1_000);
    expect(harness.callsTo('tasks.renameSubtask')).toHaveLength(1);
  });
});
