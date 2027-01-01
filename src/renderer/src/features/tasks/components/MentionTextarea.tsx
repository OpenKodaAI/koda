import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Agent } from '@/domain';
import { Textarea, type TextareaProps } from '@/design-system/primitives';
import { MentionMenu } from './MentionMenu';
import { useMentionMenu } from './use-mention-menu';

export interface MentionTextareaProps extends Omit<TextareaProps, 'value' | 'onChange'> {
  value: string;
  onValueChange: (value: string) => void;
  agents: Agent[];
  /** Where the `@` menu opens. */
  placement?: 'above' | 'below';
  /** Esc with the menu closed (e.g. cancel editing). Without it, Esc reaches the drawer. */
  onEscape?: () => void;
}

/** A textarea where typing `@` offers the agents; picking one inserts `@Name`. */
export function MentionTextarea({
  value,
  onValueChange,
  agents,
  placement = 'below',
  onEscape,
  onKeyDown,
  ...props
}: MentionTextareaProps) {
  const menuId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(value.length);
  const menu = useMentionMenu(value, caret, agents);

  const apply = (next: { text: string; caret: number }) => {
    onValueChange(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  // Drawers and dialogs listen for Esc on the document in the capture phase, so the field claims
  // it earlier (window, capture) when it has something to close itself.
  const { open, dismiss } = menu;
  useEffect(() => {
    if (!open && !onEscape) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== input.current) return;
      event.stopPropagation();
      event.preventDefault();
      if (open) dismiss();
      else onEscape?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, dismiss, onEscape]);

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu.onKeyDown(event, apply)) return;
    onKeyDown?.(event);
  };

  return (
    <div className="relative w-full">
      <Textarea
        {...props}
        ref={input}
        value={value}
        role="combobox"
        aria-expanded={menu.open}
        aria-controls={menu.open ? menuId : undefined}
        aria-activedescendant={menu.open ? `${menuId}-${menu.activeIndex}` : undefined}
        aria-autocomplete="list"
        onChange={(event) => {
          onValueChange(event.target.value);
          setCaret(event.target.selectionStart);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={keyDown}
      />
      {menu.open ? (
        <MentionMenu
          id={menuId}
          agents={menu.agents}
          activeIndex={menu.activeIndex}
          placement={placement}
          onHover={menu.setActiveIndex}
          onChoose={(agent) => {
            const next = menu.choose(agent);
            if (next) apply(next);
          }}
        />
      ) : null}
    </div>
  );
}
