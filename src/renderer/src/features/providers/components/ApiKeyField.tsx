import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Input } from '@/design-system/primitives';
import { REVEAL_MS } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useKeyInput } from '../lib/key-input';
import { concealMasked } from '../lib/mask';

export interface ApiKeyFieldProps {
  maskedKey?: string;
  /** Start in replace mode (e.g. from "Update key"). */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  /** Sends the key to the Core (Secure Form); resolves true once it is stored. */
  onSave: (key: string) => Promise<boolean>;
  invalid?: boolean;
  /**
   * Asks the Core for the saved key (`secrets.reveal`, native confirm, L03 §5.3); resolves
   * `undefined` when declined or refused. Omitted where the principal cannot reveal (a device).
   */
  onReveal?: () => Promise<string | undefined>;
}

/**
 * The saved key as the Core's masked hint (L04 §2.2: no list or view carries a key); "Reveal"
 * asks the Core for it through `secrets.reveal` and shows it here only, for 30 s at most (the
 * value lives in this component's state and nowhere else); "Replace" swaps in an uncontrolled
 * input whose value goes straight to the Secure Form.
 */
export function ApiKeyField({
  maskedKey,
  editing,
  onEditingChange,
  onSave,
  invalid,
  onReveal,
}: ApiKeyFieldProps) {
  const { t } = useTranslation('providers');
  const {
    attach,
    onChange: onKeyChange,
    valid: keyValid,
    read: readKey,
    clear: clearKey,
  } = useKeyInput();
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);

  // L03 §5.3: the UI hides a revealed value after 30 s, and whenever the key changes.
  useEffect(() => {
    if (revealed === null) return undefined;
    const timer = window.setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);
  const shownFor = `${maskedKey ?? ''}:${String(editing)}`;
  const [seen, setSeen] = useState(shownFor);
  if (seen !== shownFor) {
    setSeen(shownFor);
    setRevealed(null);
  }

  const toggleReveal = () => {
    if (revealed !== null) {
      setRevealed(null);
      return;
    }
    if (!onReveal || revealing) return;
    setRevealing(true);
    void onReveal()
      .then((value) => setRevealed(value ?? null))
      .finally(() => setRevealing(false));
  };

  if (editing || !maskedKey) {
    return (
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!keyValid || saving) return;
          setSaving(true);
          void onSave(readKey())
            .then((saved) => {
              if (saved) clearKey();
            })
            .finally(() => setSaving(false));
        }}
      >
        <Input
          ref={attach}
          autoFocus
          type="password"
          autoComplete="off"
          spellCheck={false}
          onChange={onKeyChange}
          placeholder={t('connection.pasteKey')}
          aria-label={t('connection.apiKey')}
          leading={<KeyRound strokeWidth={1.75} className="size-3.5" />}
          containerClassName="flex-1"
          className="font-mono"
        />
        {maskedKey ? (
          <Button
            variant="ghost"
            onClick={() => {
              clearKey();
              onEditingChange(false);
            }}
          >
            {t('common:actions.cancel')}
          </Button>
        ) : null}
        <Button type="submit" variant="primary" loading={saving} disabled={!keyValid || saving}>
          {t('common:actions.save')}
        </Button>
      </form>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <div
        className={cn(
          'flex h-control-md min-w-0 flex-1 items-center gap-2 rounded-lg border bg-inset px-2.5',
          invalid ? 'border-danger-line' : 'border-line',
        )}
      >
        <KeyRound strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs text-fg-secondary"
          aria-label={t('connection.apiKey')}
        >
          {revealed ?? concealMasked(maskedKey)}
        </span>
        {onReveal ? (
          <IconButton
            size="sm"
            className="-mr-1.5"
            label={revealed !== null ? t('connection.hideKey') : t('connection.revealKey')}
            aria-pressed={revealed !== null}
            disabled={revealing}
            onClick={toggleReveal}
          >
            {revealed !== null ? <EyeOff strokeWidth={1.75} /> : <Eye strokeWidth={1.75} />}
          </IconButton>
        ) : null}
      </div>
      <Button variant="secondary" onClick={() => onEditingChange(true)}>
        {t('connection.replace')}
      </Button>
    </div>
  );
}
