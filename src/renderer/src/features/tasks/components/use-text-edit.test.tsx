import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TaskView } from '@/services';
import { editTask } from '../store/task-commands';
import { useTextEdit } from './use-text-edit';

vi.mock('../store/task-commands', () => ({ editTask: vi.fn() }));
const send = vi.mocked(editTask);

/** Answers of the Core that the test gives when it wants to. */
let answers: ((version: number | false) => void)[] = [];
beforeEach(() => {
  answers = [];
  send.mockReset();
  send.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
});

function edit(field: 'title' | 'description', text: string) {
  const task = (value: string, version: number) =>
    ({ id: 'tsk_1', version, [field]: value }) as unknown as TaskView;
  const hook = renderHook(({ row }) => useTextEdit(row, field), {
    initialProps: { row: task(text, 1) },
  });
  return {
    now: () => hook.result.current,
    type: (value: string) => act(() => hook.result.current.change(value)),
    save: () => act(async () => void hook.result.current.save()),
    answer: (value: string, version: number) =>
      act(async () => {
        hook.rerender({ row: task(value, version) });
        answers.shift()?.(version);
        await Promise.resolve();
      }),
    refuse: () => act(async () => answers.shift()?.(false)),
  };
}

it('closes when nothing was typed since the save', async () => {
  const text = edit('description', 'Old');
  text.type('New');
  await text.save();
  await text.answer('New', 2);
  expect(text.now()).toMatchObject({ draft: null, saving: false, changed: false });
});

it('keeps in the field what was typed while a save was on its way', async () => {
  const text = edit('description', 'Old');
  text.type('New');
  await text.save();
  text.type('New and more');
  await text.answer('New', 2);
  expect(text.now()).toMatchObject({ draft: 'New and more', saving: false, changed: false });
  await text.save();
  expect(send).toHaveBeenLastCalledWith('tsk_1', { description: 'New and more' }, 2);
});

it('sends a title that was left again once the first save has answered', async () => {
  const text = edit('title', 'Old');
  text.type('New');
  await text.save();
  text.type('Newer');
  await text.save();
  expect(send).toHaveBeenCalledTimes(1);
  await text.answer('New', 2);
  expect(send).toHaveBeenLastCalledWith('tsk_1', { title: 'Newer' }, 2);
  await text.answer('Newer', 3);
  expect(send).toHaveBeenCalledTimes(2);
  expect(text.now()).toMatchObject({ draft: null, saving: false });
});

it('keeps a refused text and sends nothing more', async () => {
  const text = edit('title', 'Old');
  text.type('New');
  await text.save();
  text.type('Newer');
  await text.save();
  await text.refuse();
  expect(send).toHaveBeenCalledTimes(1);
  expect(text.now()).toMatchObject({ draft: 'Newer', saving: false });
});
