import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { newCommandKey, runCommand, type TakeoverInput } from '@/services';
import { InputQueue } from '../lib/input-queue';
import {
  buttonOf,
  isReleaseChord,
  keyInput,
  modifiersOf,
  pointOf,
  textInputs,
  wheelInput,
  type PointerButton,
} from '../lib/takeover-input';

interface Options {
  /** The element over the picture. A text field, so that an input method and a paste work. */
  ref: RefObject<HTMLTextAreaElement | null>;
  computerSessionId: string;
  size: { widthPx: number; heightPx: number };
  /** The person gave the keyboard back. */
  onRelease: () => void;
}

/** Sends what the person does over the picture to the page. Nothing is kept (L23 §5.8). */
export function useTakeoverInput({ ref, computerSessionId, size, onRelease }: Options): void {
  const queue = useMemo(
    () =>
      new InputQueue((event) =>
        runCommand('computer.takeover.input', {
          computerSessionId: computerSessionId as `cus_${string}`,
          inputId: newCommandKey(),
          event,
        }).then(
          () => true,
          // The data layer says why. What waits behind it would reach another page.
          () => false,
        ),
      ),
    [computerSessionId],
  );
  const latest = useRef({ size, onRelease });
  useEffect(() => {
    latest.current = { size, onRelease };
  });

  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    const life = new AbortController();
    const { signal } = life;
    let held: PointerButton | undefined;
    /** Keys that are down, for the moment the view loses the keyboard. */
    const down = new Map<string, TakeoverInput>();
    const point = (event: MouseEvent) =>
      pointOf(event, field.getBoundingClientRect(), latest.current.size);
    const own = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    const mouse = (type: 'move' | 'down' | 'up') => (event: MouseEvent) => {
      const button = type === 'move' ? held : buttonOf(event.button);
      if (type !== 'move' && !button) return;
      if (type === 'down') {
        held = button;
        field.focus();
      } else if (type === 'up') held = undefined;
      own(event);
      queue.push({
        kind: 'mouse',
        type,
        ...point(event),
        button: button ?? 'none',
        clickCount: type === 'move' ? 0 : Math.min(event.detail, 3),
        modifiers: modifiersOf(event),
      });
    };
    const key = (event: KeyboardEvent) => {
      if (isReleaseChord(event)) {
        own(event);
        if (event.type === 'keydown') latest.current.onRelease();
        return;
      }
      // A shortcut of Koda must not run while the page has the keyboard.
      event.stopPropagation();
      const input = keyInput(event);
      if (!input) return;
      event.preventDefault();
      if (input.kind === 'key') {
        if (input.type === 'down') down.set(input.code || input.key, input);
        else down.delete(input.code || input.key);
      }
      queue.push(input);
    };
    const text = (value: string) => {
      field.value = '';
      for (const input of textInputs(value)) queue.push(input);
    };
    const letGo = () => {
      for (const input of down.values())
        if (input.kind === 'key')
          queue.push({
            kind: 'key',
            type: 'up',
            key: input.key,
            code: input.code,
            modifiers: [],
          });
      down.clear();
      field.value = '';
    };

    const on = <K extends keyof HTMLElementEventMap>(
      name: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ) => field.addEventListener(name, listener, { signal, passive: false });
    on('mousemove', mouse('move'));
    on('mousedown', mouse('down'));
    on('mouseup', mouse('up'));
    on('pointerdown', (event) => field.setPointerCapture?.(event.pointerId));
    on('contextmenu', own);
    on('wheel', (event) => {
      own(event);
      queue.push(wheelInput(event, point(event)));
    });
    on('keydown', key);
    on('keyup', key);
    on('compositionend', (event) => text(event.data));
    on('input', (event) => {
      // What a system dialog wrote into the field, such as an emoji. A word that an input method
      // still writes comes with `compositionend`.
      if (field.value && !(event as InputEvent).isComposing) text(field.value);
    });
    on('paste', (event) => {
      own(event);
      text(event.clipboardData?.getData('text/plain') ?? '');
    });
    on('blur', letGo);
    return () => {
      life.abort();
      queue.clear();
      field.value = '';
    };
  }, [queue, ref]);
}
