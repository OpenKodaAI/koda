import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { RemoteReach } from '@/services';
import { SettingRow } from '../components/SettingRow';
import { REACHES, reachIcons } from './reach';
import { ReachPath } from './ReachPath';

export interface ReachRowProps {
  /** What is picked now, also when it still needs an address. */
  value: RemoteReach;
  /** The pick is not in use yet: its address comes first. */
  waiting: boolean;
  /** A device can come in this way now. */
  live: boolean;
  onPick: (reach: RemoteReach) => void;
}

/** How devices get to this computer: five tiles, then what the picked one asks for and risks. */
export function ReachRow({ value, waiting, live, onPick }: ReachRowProps) {
  const { t } = useTranslation('settings');
  const name = useId();
  return (
    <SettingRow
      id="remoteReach"
      below={
        <div className="flex flex-col gap-3">
          <div
            role="radiogroup"
            aria-label={t('rows.remoteReach.label')}
            className="grid grid-cols-2 gap-2 @lg:grid-cols-5"
          >
            {REACHES.map((reach) => {
              const Icon = reachIcons[reach];
              return (
                <label
                  key={reach}
                  className="relative flex items-center gap-2 rounded-lg border border-line px-3 py-2.5 text-sm text-fg-secondary transition-colors duration-(--duration-fast) hover:border-line-strong hover:text-fg has-checked:border-fg has-checked:bg-selected has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring @lg:flex-col @lg:gap-1.5 @lg:px-2 @lg:py-3 @lg:text-center"
                >
                  <input
                    type="radio"
                    name={name}
                    value={reach}
                    checked={value === reach}
                    onChange={() => onPick(reach)}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                  <Icon aria-hidden strokeWidth={1.75} className="size-5 shrink-0" />
                  {t(`remoteAccess.reach.${reach}`)}
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <ReachPath reach={value} live={live && !waiting} />
            <p className="min-w-52 flex-1 text-xs text-fg-secondary">
              {t(`remoteAccess.reachNote.${value}`)}
            </p>
          </div>
          {waiting ? (
            <p role="status" className="text-xs text-warning">
              {t(`remoteAccess.needs.${value}`)}
            </p>
          ) : null}
          {value === 'tunnel' || value === 'relay' ? (
            <p role="note" className="flex gap-2 text-xs text-warning">
              <TriangleAlert aria-hidden strokeWidth={1.75} className="mt-px size-3.5 shrink-0" />
              <span>
                {t('remoteAccess.risk')} {value === 'relay' ? t('remoteAccess.riskRelay') : null}
              </span>
            </p>
          ) : null}
        </div>
      }
    />
  );
}
