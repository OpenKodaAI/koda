import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Input } from '@/design-system/primitives';
import { runCommand } from '@/services/data/hooks';
import type { OutputOf } from '@/services/procedures';

type Settings = OutputOf<'bridge.pairings'>['settings'];

/** The limits of `BRIDGE_LIMITS`: the Core refuses anything else. */
const FIELDS = [
  { name: 'senderHourlyLimit', min: 1, max: 300 },
  { name: 'senderQueueLimit', min: 1, max: 20 },
] as const;

/** How much one person may send (§5.14 rule 6). */
export function BridgeLimits({ settings }: { settings: Settings }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {FIELDS.map((field) => (
        <LimitField key={field.name} settings={settings} {...field} />
      ))}
    </div>
  );
}

function LimitField(props: {
  settings: Settings;
  name: 'senderHourlyLimit' | 'senderQueueLimit';
  min: number;
  max: number;
}) {
  const { settings, name, min, max } = props;
  const { t } = useTranslation('integrations');
  const id = useId();
  const value = settings[name];
  /** What was typed over `over`; a new stored value replaces it. What was refused stays. */
  const [draft, setDraft] = useState<{ text: string; over: number; sent?: boolean }>();
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  if (draft && draft.over !== value) setDraft(undefined);
  const text = draft?.over === value ? draft.text : String(value);
  const save = async () => {
    // Enter saves and then the field loses the focus, which saves as well: one of them is enough.
    if (saving || draft?.sent) return;
    const next = text.trim() === '' ? Number.NaN : Number(text);
    const wrong = !Number.isInteger(next) || next < min || next > max;
    setInvalid(wrong);
    if (wrong || next === value) return;
    setSaving(true);
    try {
      await runCommand('bridge.setSettings', { accountId: settings.accountId, [name]: next });
      setDraft({ text, over: value, sent: true });
    } catch {
      // The data layer said why.
    } finally {
      setSaving(false);
    }
  };
  return (
    <Field
      label={t(`bridge.${name}`)}
      error={invalid ? t('bridge.range', { min, max }) : undefined}
      htmlFor={id}
    >
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={1}
        value={text}
        readOnly={saving}
        onChange={(event) => setDraft({ text: event.target.value, over: value })}
        onKeyDown={(event) => event.key === 'Enter' && void save()}
        onBlur={() => void save()}
      />
    </Field>
  );
}
