import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';
import { hueColor } from '../../components/StateGlyph';
import { normalizeLabel, palette } from '../../lib/workflow';
import { ColorSwatches } from '../components/ColorSwatches';
import { useHold } from '@/shared/hooks/use-hold';
import { useEscape } from '../lib/use-escape';
import type { NameCheck } from '../lib/validate';
import { GroupField } from './GroupField';

export interface LabelDraft {
  name: string;
  group: string;
  description: string;
  hue: number;
}

const labelHues = palette.filter((hue): hue is number => hue !== null);

export interface LabelEditorProps {
  initial: LabelDraft;
  groups: string[];
  check: (name: string) => NameCheck;
  /** `opened` is what the form started from: a field that is the same in both was not changed. */
  onSave: (draft: LabelDraft & { name: string }, opened: LabelDraft) => Promise<void>;
  onCancel: () => void;
}

/** Inline form for creating or editing a label. Enter saves, Esc cancels. */
export function LabelEditor({ initial, groups, check, onSave, onCancel }: LabelEditorProps) {
  const { t } = useTranslation('tasks');
  const [opened] = useState(initial);
  const [draft, setDraft] = useState(opened);
  const [busy, setBusy] = useState(false);
  const fields = useHold<HTMLDivElement>(busy);
  const [error, setError] = useState<NameCheck['error']>();
  const nameRef = useRef<HTMLInputElement>(null);
  const messageId = useId();
  const normal = normalizeLabel(draft.name);
  const showNormal = !error && normal !== '' && normal !== draft.name.trim();

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      nameRef.current?.focus();
      nameRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const result = check(draft.name);
    if (result.error) {
      setError(result.error);
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    await onSave({ ...draft, name: result.name }, opened);
    setBusy(false);
  };

  const formRef = useEscape<HTMLFormElement>(onCancel);

  return (
    <form ref={formRef} onSubmit={(event) => void submit(event)} className="p-2">
      <div ref={fields} className="flex flex-col gap-2.5">
        <div className="flex items-start gap-2">
          <span className="flex h-control-md w-6 shrink-0 items-center justify-center">
            <span
              aria-hidden
              style={{ backgroundColor: hueColor(draft.hue) }}
              className="size-2.5 rounded-full"
            />
          </span>
          <div className="flex w-52 shrink-0 flex-col gap-1.5">
            <Input
              ref={nameRef}
              value={draft.name}
              onChange={(event) => {
                setDraft({ ...draft, name: event.target.value });
                setError(undefined);
              }}
              aria-label={t('workflow.labels.name')}
              placeholder={t('workflow.labels.namePlaceholder')}
              invalid={Boolean(error)}
              aria-describedby={error || showNormal ? messageId : undefined}
              maxLength={32}
            />
            {error ? (
              <p id={messageId} role="alert" className="text-xs text-danger">
                {t(`workflow.labels.errors.${error}`)}
              </p>
            ) : showNormal ? (
              <p id={messageId} className="truncate text-xs text-fg-muted">
                {t('workflow.labels.nameHint', { name: normal })}
              </p>
            ) : null}
          </div>
          <Input
            value={draft.description}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            aria-label={t('workflow.labels.descriptionLabel')}
            placeholder={t('workflow.labels.descriptionPlaceholder')}
            containerClassName="min-w-0 flex-1"
            maxLength={120}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 pl-8">
          <GroupField
            value={draft.group}
            onChange={(group) => setDraft({ ...draft, group })}
            groups={groups}
            className="w-52"
          />
          <ColorSwatches
            value={draft.hue}
            onChange={(hue) => setDraft({ ...draft, hue })}
            hues={labelHues}
            className="ml-1"
          />
          <span className="flex-1" />
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            {t('workflow.actions.cancel')}
          </Button>
          <Button type="submit" variant="primary" size="sm">
            {t('workflow.actions.save')}
          </Button>
        </div>
      </div>
    </form>
  );
}
