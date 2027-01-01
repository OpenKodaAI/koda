import { Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, Input } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { SettingRow } from './SettingRow';

export interface NumberSettingProps {
  /** Row id; also the id of the field. */
  id: string;
  value: number | undefined;
  min: number;
  max: number;
  /** Text after the number, such as "minutes". */
  unit?: string;
  disabled?: boolean;
  /** A number that is an address, not an amount (a port): no − and +. */
  plain?: boolean;
  /** How far one press of − or + goes; read from the range when it is left out. */
  step?: number;
  /** Stores the number and answers whether the Core took it. */
  onSave: (value: number) => Promise<boolean>;
}

/** One press moves a small range by 1 and a big one by a round part of it. */
function stepOf(min: number, max: number): number {
  const range = max - min;
  return range <= 60 ? 1 : range <= 400 ? 5 : 10 ** Math.floor(Math.log10(range / 20));
}

/** The presses of − and + settle before the number is stored. */
const SETTLE_MS = 400;

/**
 * A whole number with − and + around it. It saves a moment after a press,
 * or when the field is left or on Enter; Escape puts the stored one back.
 * What the Core refuses stays in the field, so the person can correct it.
 */
export function NumberSetting({
  id,
  value,
  min,
  max,
  unit,
  disabled,
  plain = false,
  step = stepOf(min, max),
  onSave,
}: NumberSettingProps) {
  const { t, i18n } = useTranslation('settings');
  /** What was typed over `over`; a new stored value replaces it. */
  const [draft, setDraft] = useState<{ text: string; over: number | undefined; sent?: boolean }>();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState(false);
  const stored = value === undefined ? '' : String(value);
  const text = draft && draft.over === value ? draft.text : stored;
  const number = /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;
  const invalid = text !== stored && !(number >= min && number <= max);
  const format = new Intl.NumberFormat(i18n.language).format;

  const commit = async () => {
    if (saving || invalid || draft?.sent || text.trim() === stored) return;
    setSaving(true);
    const saved = await onSave(number);
    setRefused(!saved);
    // Leaving the field before the new number is read back must not send it twice.
    if (saved) setDraft({ text, over: value, sent: true });
    setSaving(false);
  };

  const latest = useRef(commit);
  useEffect(() => {
    latest.current = commit;
  });
  const settle = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(settle.current), []);
  const nudge = (direction: 1 | -1) => {
    const from = Number.isNaN(number) ? (value ?? min) : number;
    // 7 with a step of 5 goes to 10, then 15: the numbers stay round.
    const next =
      direction === 1 ? (Math.floor(from / step) + 1) * step : (Math.ceil(from / step) - 1) * step;
    setRefused(false);
    setDraft({ text: String(Math.min(max, Math.max(min, next))), over: value });
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => void latest.current(), SETTLE_MS);
  };

  return (
    <SettingRow
      id={id}
      htmlFor={`setting-${id}`}
      below={
        invalid ? (
          <p id={`setting-${id}-range`} role="alert" className="text-xs text-danger">
            {t('number.range', { min: format(min), max: format(max) })}
          </p>
        ) : null
      }
    >
      {value === undefined ? (
        <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
      ) : (
        <Input
          id={`setting-${id}`}
          variant="pill"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          readOnly={saving}
          disabled={disabled}
          invalid={invalid || (refused && text !== stored)}
          aria-describedby={invalid ? `setting-${id}-range` : undefined}
          containerClassName={cn(
            'font-medium hover:bg-control-hover',
            plain ? 'w-24' : 'w-auto min-w-36 gap-1 px-0.5',
          )}
          className={cn('w-10 tabular', plain || unit ? 'text-right' : 'text-center')}
          leading={
            plain ? undefined : (
              <IconButton
                size="sm"
                label={t('number.less')}
                aria-controls={`setting-${id}`}
                disabled={disabled || number <= min}
                onClick={() => nudge(-1)}
              >
                <Minus strokeWidth={1.75} />
              </IconButton>
            )
          }
          trailing={
            plain ? undefined : (
              <>
                {unit ? (
                  <span className="text-xs font-normal whitespace-nowrap text-fg-muted">
                    {unit}
                  </span>
                ) : null}
                <IconButton
                  size="sm"
                  label={t('number.more')}
                  aria-controls={`setting-${id}`}
                  disabled={disabled || number >= max}
                  onClick={() => nudge(1)}
                >
                  <Plus strokeWidth={1.75} />
                </IconButton>
              </>
            )
          }
          onChange={(event) => {
            setRefused(false);
            setDraft({ text: event.target.value, over: value });
          }}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void commit();
            if (event.key === 'Escape') setDraft(undefined);
            if (!plain && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
              event.preventDefault();
              nudge(event.key === 'ArrowUp' ? 1 : -1);
            }
          }}
        />
      )}
    </SettingRow>
  );
}
