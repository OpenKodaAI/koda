import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import {
  arrowOverMention,
  deleteMention,
  insertAroundMentions,
  snapSelection,
  type MentionTarget,
  type TextSelection,
} from '../model';

const selectionOf = (field: HTMLTextAreaElement): TextSelection => ({
  start: field.selectionStart,
  end: field.selectionEnd,
  direction: field.selectionDirection,
});

const sameSelection = (a: TextSelection, b: TextSelection) =>
  a.start === b.start && a.end === b.end;

/**
 * Makes every `@Name` in the composer behave as one character: arrows step over it, a click
 * inside snaps to its nearest edge, a selection that cuts it grows to cover it, Backspace/Delete
 * remove it whole and typing never lands inside or flush against it. The pure rules live in
 * `lib/mentions.ts`; this wires them to the textarea.
 */
export function useAtomicMentions(
  input: RefObject<HTMLTextAreaElement | null>,
  text: string,
  targets: MentionTarget[],
  setText: (text: string, caret: number) => void,
) {
  const pointerDown = useRef(false);
  // The native listeners read the latest values without re-binding on every keystroke.
  const latest = useRef({ text, targets, setText });
  useEffect(() => {
    latest.current = { text, targets, setText };
  });

  const select = (field: HTMLTextAreaElement, next: TextSelection) =>
    field.setSelectionRange(next.start, next.end, next.direction ?? 'none');

  const snap = (field: HTMLTextAreaElement) => {
    const current = selectionOf(field);
    const next = snapSelection(field.value, current, latest.current.targets);
    if (!sameSelection(current, next)) select(field, next);
  };

  useEffect(() => {
    const field = input.current;
    if (!field) return;
    // Typing, pasting or deleting a selection goes through here before the text changes.
    const onBeforeInput = (event: InputEvent) => {
      if (event.isComposing) return;
      const { targets: all, setText: write } = latest.current;
      const current = selectionOf(field);
      const inserting = event.inputType.startsWith('insert');
      if (!inserting && current.start === current.end) return;
      const inserted = event.inputType === 'insertLineBreak' ? '\n' : (event.data ?? '');
      if (inserting && inserted === '' && event.inputType !== 'insertLineBreak') return;
      const next = insertAroundMentions(field.value, current, inserting ? inserted : '', all);
      if (!next) return;
      event.preventDefault();
      write(next.text, next.caret);
    };
    const onPointerUp = () => {
      if (!pointerDown.current) return;
      pointerDown.current = false;
      snap(field);
    };
    field.addEventListener('beforeinput', onBeforeInput);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      field.removeEventListener('beforeinput', onBeforeInput);
      window.removeEventListener('pointerup', onPointerUp);
    };
    // `snap` only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  /** Handles mention-aware keys; returns true when it took the key. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const field = event.currentTarget;
    const current = selectionOf(field);
    if (
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      const next = arrowOverMention(text, current, event.key, event.shiftKey, targets);
      if (!next) return false;
      event.preventDefault();
      select(field, next);
      return true;
    }
    // Plain and word deletion take the whole mention; ⌘⌫ (whole line) stays native.
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey) {
      if (current.start !== current.end) return false;
      const next = deleteMention(text, current.start, event.key, targets);
      if (!next) return false;
      event.preventDefault();
      setText(next.text, next.caret);
      return true;
    }
    return false;
  };

  return {
    onKeyDown,
    /** Keyboard selection changes snap at once; a pointer drag snaps when it ends. */
    onSelect: (field: HTMLTextAreaElement) => {
      if (!pointerDown.current) snap(field);
    },
    onPointerDown: () => {
      pointerDown.current = true;
    },
  };
}
