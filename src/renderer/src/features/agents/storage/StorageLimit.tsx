import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentStorage } from '@/domain';
import { Input, SegmentedControl, Select, Switch } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { SettingRow } from '../sections/SettingRow';
import { freeBytes, GB, limitPresets, splitBytes, toBytes, type SizeUnit } from '../lib/storage';

export interface StorageLimitProps {
  storage: AgentStorage;
  onLimitChange: (limitBytes: number | null) => void;
}

const DEFAULT_LIMIT = 5 * GB;
const units: SizeUnit[] = ['MB', 'GB', 'TB'];

/** Limit on/off, presets (1 / 5 / 10 / 25 GB) or a custom size, and the free space it leaves. */
export function StorageLimit({ storage, onLimitChange }: StorageLimitProps) {
  const { t } = useTranslation('agents');
  const limit = storage.limitBytes;
  const isPreset = limit !== null && (limitPresets as readonly number[]).includes(limit);
  const [custom, setCustom] = useState(!isPreset && limit !== null);
  const split = splitBytes(limit ?? DEFAULT_LIMIT);
  const [draftValue, setDraftValue] = useState(String(split.value));
  const free = freeBytes(storage);

  const setCustomValue = (value: string, unit: SizeUnit) => {
    setDraftValue(value);
    const number = Number(value.replace(',', '.'));
    if (Number.isFinite(number) && number > 0) onLimitChange(toBytes(number, unit));
  };

  return (
    <div className="rounded-lg border border-line bg-surface">
      <SettingRow
        title={t('storage.limit')}
        info={t('storage.limitHint')}
        control={
          <Switch
            checked={limit !== null}
            onCheckedChange={(on) => onLimitChange(on ? DEFAULT_LIMIT : null)}
            aria-label={t('storage.limit')}
          />
        }
      />
      {limit !== null ? (
        <div className="flex flex-wrap items-center gap-3 px-4 pb-3.5">
          <SegmentedControl<string>
            size="sm"
            aria-label={t('storage.limitSize')}
            value={custom ? 'custom' : String(limit)}
            onValueChange={(value) => {
              if (value === 'custom') {
                setCustom(true);
                setDraftValue(String(splitBytes(limit).value));
                return;
              }
              setCustom(false);
              onLimitChange(Number(value));
            }}
            options={[
              ...limitPresets.map((bytes) => ({ value: String(bytes), label: formatBytes(bytes) })),
              { value: 'custom', label: t('storage.custom') },
            ]}
            className="self-start"
          />
          {custom ? (
            <div className="flex items-center gap-2">
              <Input
                inputMode="decimal"
                aria-label={t('storage.customValue')}
                value={draftValue}
                onChange={(event) => setCustomValue(event.target.value, split.unit)}
                containerClassName="w-28"
              />
              <Select<SizeUnit>
                aria-label={t('storage.unit')}
                value={split.unit}
                onValueChange={(unit) => setCustomValue(draftValue, unit)}
                options={units.map((unit) => ({ value: unit, label: unit }))}
                className="w-24"
              />
            </div>
          ) : null}
          <p className="text-xs text-fg-muted tabular">
            {free !== null && free > 0
              ? t('storage.freeAfter', { free: formatBytes(free) })
              : t('storage.overBy', { over: formatBytes(storage.usedBytes - limit) })}
          </p>
        </div>
      ) : null}
    </div>
  );
}
