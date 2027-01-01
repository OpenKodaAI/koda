import { ArrowDown, ArrowUpDown, X } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/design-system/primitives';
import type { EgressHost } from './types';

export interface HostChipsProps {
  kind: EgressHost['class'];
  rows: EgressHost[];
  /** Whose host it is, when it is not for every agent. */
  owner: (row: EgressHost) => string | undefined;
  disabled: boolean;
  onRemove: (row: EgressHost) => void;
}

/** The hosts of one class (L09 §5.11): what the class lets a command do, then one chip per host. */
export function HostChips({ kind, rows, owner, disabled, onRemove }: HostChipsProps) {
  const { t } = useTranslation('settings');
  const title = useId();
  if (rows.length === 0) return null;
  const Icon = kind === 'fetch-only' ? ArrowDown : ArrowUpDown;
  return (
    <div className="flex flex-col gap-2">
      <span id={title} className="flex items-center gap-1.5 text-xs text-fg-secondary">
        <Icon aria-hidden strokeWidth={1.75} className="size-3.5" />
        {t(`safety.hosts.class.${kind}`)}
      </span>
      <ul aria-labelledby={title} className="flex flex-wrap gap-1.5">
        {rows.map((row) => (
          <li
            key={`${row.scope}:${row.scopeId ?? ''}:${row.host}`}
            data-host={row.host}
            className="flex max-w-full items-center gap-1 rounded-md bg-inset py-0.5 pr-0.5 pl-2"
          >
            <span className="min-w-0 font-mono text-xs break-all text-fg">{row.host}</span>
            {owner(row) ? <span className="text-xs text-fg-muted">{owner(row)}</span> : null}
            <IconButton
              size="sm"
              label={t('list.remove', { item: row.host })}
              disabled={disabled}
              onClick={() => onRemove(row)}
            >
              <X strokeWidth={1.75} />
            </IconButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
