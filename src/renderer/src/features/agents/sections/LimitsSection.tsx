import { Footprints, Layers, Timer, type LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/design-system/primitives';
import { AGENT_RUN_LIMITS } from '@/services';
import { useDraft } from '../store/draft-context';
import { DayBudget } from './DayBudget';
import { SectionFrame } from './SectionFrame';
import { SettingRow } from './SettingRow';

type Limit = keyof typeof AGENT_RUN_LIMITS;
const limits = ['taskLimit', 'maxSteps', 'maxRunMinutes'] as const;
const icons: Record<Limit, LucideIcon> = {
  taskLimit: Layers,
  maxSteps: Footprints,
  maxRunMinutes: Timer,
};

/** L10 §9: how much one agent does at once, in one run and in one day. */
export function LimitsSection() {
  const { t } = useTranslation('agents');
  return (
    <SectionFrame section="limits">
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('limits.run')}</h3>
        <div className="divide-y divide-line rounded-lg border border-line bg-surface">
          {limits.map((name) => (
            <LimitRow key={name} name={name} />
          ))}
        </div>
      </div>
      <DayBudget />
    </SectionFrame>
  );
}

/** The draft takes only a number in range; leaving the field puts back what the draft holds. */
function LimitRow({ name }: { name: Limit }) {
  const { t } = useTranslation('agents');
  const id = useId();
  const Icon = icons[name];
  const all = useDraft((state) => state.draft.limits);
  const set = useDraft((state) => state.set);
  const [typed, setTyped] = useState<string>();
  const { min, max } = AGENT_RUN_LIMITS[name];
  const text = typed ?? String(all[name]);
  const read = (value: string) => {
    const number = /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;
    return number >= min && number <= max ? number : undefined;
  };
  const invalid = read(text) === undefined;
  return (
    <SettingRow
      title={<label htmlFor={id}>{t(`limits.${name}.label`)}</label>}
      icon={<Icon strokeWidth={1.75} />}
      info={t(`limits.${name}.hint`)}
      description={
        invalid ? (
          <span role="alert" className="text-danger">
            {t('limits.range', { min, max })}
          </span>
        ) : undefined
      }
      control={
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          value={text}
          invalid={invalid}
          aria-description={t(`limits.${name}.hint`)}
          containerClassName="w-36"
          trailing={<span className="text-xs text-fg-muted">{t(`limits.unit.${name}`)}</span>}
          onChange={(event) => {
            setTyped(event.target.value);
            const number = read(event.target.value);
            if (number !== undefined) set('limits', { ...all, [name]: number });
          }}
          onBlur={() => setTyped(undefined)}
        />
      }
    />
  );
}
