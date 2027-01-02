import { afterEach, beforeEach, expect, it } from 'vitest';
import { useChatStore } from '../../store/chat-store';
import { addToDraft } from './add-to-draft';
import { composerInputId } from './Composer';

const draft = () => useChatStore.getState().chats['dm-rune']?.draft;

beforeEach(() => useChatStore.setState({ chats: { 'dm-rune': { draft: '' } as never } }));
afterEach(() => {
  useChatStore.setState({ chats: {} });
  document.body.replaceChildren();
});

it('puts words in the composer and goes there, after what was typed', async () => {
  const input = document.createElement('textarea');
  input.id = composerInputId('dm-rune');
  document.body.append(input);
  addToDraft('dm-rune', '@Gmail Summarize this.');
  expect(draft()).toBe('@Gmail Summarize this.');
  addToDraft('dm-rune', '@Linear And this.');
  expect(draft()).toBe('@Gmail Summarize this.\n@Linear And this.');
  await expect.poll(() => document.activeElement).toBe(input);
});
