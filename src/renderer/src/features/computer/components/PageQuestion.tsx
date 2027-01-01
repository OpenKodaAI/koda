import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';
import type { PageDialog } from '@/services';

/** `alert`, `confirm`, `prompt` and the question before a page closes, for a page without a window. */
export function PageQuestion({
  dialog,
  onAnswer,
  onRelease,
}: {
  dialog: PageDialog;
  onAnswer: (accept: boolean, text?: string) => void;
  /** Shift+Escape gives the keyboard back, as over the page. */
  onRelease: () => void;
}) {
  const { t } = useTranslation('computer');
  const [title, words] = [useId(), useId()];
  const root = useRef<HTMLFormElement>(null);
  const { kind, text, defaultText = '' } = dialog;
  const [value, setValue] = useState(defaultText);
  const leaving = kind === 'beforeunload';

  useEffect(() => {
    // The page had the keyboard until now. A key that was meant for it must not press a button, so
    // the box takes the focus, or the field. A person who is somewhere else stays there.
    if (document.activeElement !== document.body) return;
    const box = root.current;
    const field = box?.querySelector('input');
    (field ?? box)?.focus();
    field?.select();
  }, []);

  const send = (event: FormEvent) => {
    event.preventDefault();
    onAnswer(true, kind === 'prompt' ? value : undefined);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) onRelease();
    else onAnswer(false);
  };

  return (
    <div className="absolute inset-0 flex items-center justify-center overflow-auto bg-inset/80 p-3">
      {/* An alertdialog is interactive: Escape answers it from every control in it. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <form
        ref={root}
        role="alertdialog"
        aria-labelledby={title}
        aria-describedby={words}
        tabIndex={-1}
        onSubmit={send}
        onKeyDown={key}
        className="m-auto flex w-full max-w-sm flex-col gap-3 rounded-lg border border-line bg-overlay p-4 text-sm shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <h4 id={title} className="font-medium text-fg">
          {t(leaving ? 'takeover.dialog.leaves' : 'takeover.dialog.page')}
        </h4>
        <p
          id={words}
          className="max-h-32 overflow-y-auto wrap-anywhere whitespace-pre-wrap text-fg-secondary"
        >
          {text || t('takeover.dialog.noText')}
        </p>
        {kind === 'prompt' ? (
          <Input
            aria-label={t('takeover.dialog.answer')}
            value={value}
            maxLength={2_000}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setValue(event.target.value)}
          />
        ) : null}
        <div className="flex justify-end gap-2">
          {kind === 'alert' ? null : (
            <Button size="sm" onClick={() => onAnswer(false)}>
              {t(leaving ? 'takeover.dialog.stay' : 'takeover.dialog.cancel')}
            </Button>
          )}
          <Button size="sm" variant="primary" type="submit">
            {t(leaving ? 'takeover.dialog.leave' : 'takeover.dialog.ok')}
          </Button>
        </div>
      </form>
    </div>
  );
}
