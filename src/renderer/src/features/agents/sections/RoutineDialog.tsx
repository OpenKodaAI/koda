import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Fold, Input, Skeleton, Textarea } from '@/design-system/primitives';
import {
  MissedFields,
  RoutineHost,
  WhenFields,
  blankDraft,
  draftFromAutomation,
  storedTriggerLabel,
  toCreate,
  offerLaunchAtLogin,
  prepareSave,
  rebaseDraft,
  sameDraft,
  newestDraft,
  useAutomation,
  type AutomationDraft,
} from '@/features/automations';
import { newCommandKey, runCommand } from '@/services';
import { useHold } from '@/shared/hooks/use-hold';
import { translateMessage } from '@/shared/i18n/translate-message';

type RoutineId = `rtn_${string}`;
type Detail = NonNullable<ReturnType<typeof useAutomation>['data']>;

export interface RoutineDialogProps {
  agentId: string;
  /** `'new'`, the id of a routine, or null while it is closed. */
  editing: string | null;
  onEditingChange: (editing: string | null) => void;
}

export function RoutineDialog({ agentId, editing, onEditingChange }: RoutineDialogProps) {
  const { t } = useTranslation('agents');
  const close = () => onEditingChange(null);
  return (
    <Dialog
      open={editing !== null}
      onOpenChange={(open) => (open ? undefined : close())}
      size="lg"
      title={editing === 'new' ? t('routines.newTitle') : t('routines.editTitle')}
      description={t('routines.dialogHint')}
      closeLabel={t('common:actions.close')}
    >
      {editing === 'new' ? (
        <RoutineForm
          agentId={agentId}
          routine={undefined}
          onClose={close}
          onCreated={onEditingChange}
        />
      ) : editing ? (
        <SavedRoutine key={editing} id={editing} agentId={agentId} onClose={close} />
      ) : null}
    </Dialog>
  );
}

function SavedRoutine({ id, ...form }: { id: string; agentId: string; onClose: () => void }) {
  const { data, error } = useAutomation(id);
  if (data) return <RoutineForm routine={data} {...form} />;
  if (error) return <p role="alert">{translateMessage(error.messageRef)}</p>;
  return <Skeleton className="h-60 w-full" />;
}

interface RoutineFormProps {
  agentId: string;
  routine: Detail | undefined;
  onClose: () => void;
  onCreated?: (id: string) => void;
}

function RoutineForm({ agentId, routine, onClose, onCreated }: RoutineFormProps) {
  const { t } = useTranslation('agents');
  const [base, setBase] = useState(() =>
    routine ? draftFromAutomation(routine) : blankDraft(agentId),
  );
  const [draft, setDraft] = useState<AutomationDraft>(base);
  // What is typed while a save is on its way is not in what was sent: the dialog stays open on it.
  const latest = useRef(draft);
  const [replaced, setReplaced] = useState(false);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState(newCommandKey);
  const fields = useHold<HTMLDivElement>(saving && !routine);
  const put = (next: AutomationDraft) => {
    latest.current = next;
    setDraft(next);
  };
  const set = (patch: Partial<AutomationDraft>) => put({ ...latest.current, ...patch });
  const { preset, days } = draft.schedule;
  const noDays = draft.triggerKind === 'schedule' && preset === 'custom' && days.length === 0;
  const errors = {
    name: draft.name.trim() ? undefined : t('routines.errors.name'),
    instruction: draft.prompt.trim() ? undefined : t('routines.errors.instruction'),
  };

  const update = async (shown: Detail) => {
    const next = prepareSave(base, draft, await newestDraft(shown), storedTriggerLabel);
    setReplaced(next.patch === undefined);
    if (!next.patch) {
      setBase(next.newest);
      put(rebaseDraft(draft, latest.current, next.draft));
      return;
    }
    let saved = next.newest;
    if (Object.keys(next.patch).length > 0) {
      const id = shown.id as RoutineId;
      const row = await runCommand('routines.update', { id, patch: next.patch });
      // The answer has no instruction: it is what was sent.
      saved = draftFromAutomation({ ...row, prompt: next.draft.prompt });
    }
    const rest = rebaseDraft(draft, latest.current, saved);
    if (sameDraft(saved, rest)) return onClose();
    setBase(saved);
    put(rest);
  };

  const save = async () => {
    setTouched(true);
    if (errors.name || errors.instruction || noDays || saving) return;
    setSaving(true);
    try {
      if (routine) return await update(routine);
      // The rest of a routine is fixed (L18 §1.1): its results go to the agent's own chat.
      const { name, prompt, trigger, agentId: owner } = toCreate(draft, storedTriggerLabel(draft));
      const row = await runCommand('routines.create', {
        name,
        prompt,
        trigger,
        agentId: owner,
        idempotencyKey: key,
      });
      void offerLaunchAtLogin(row);
      // A webhook has its address and secret only now, so the dialog stays open on them.
      if (draft.triggerKind === 'webhook') onCreated?.(row.id);
      else onClose();
    } catch {
      // The data layer said why. What was typed stays, and a changed draft is another command.
      setKey(newCommandKey());
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(submit) => {
        submit.preventDefault();
        // The secret of a webhook has a form of its own inside this dialog.
        if (submit.target === submit.currentTarget) void save();
      }}
    >
      <div ref={fields} className="flex flex-col gap-5">
        <Field label={t('routines.name')} error={touched ? errors.name : undefined}>
          <Input
            value={draft.name}
            placeholder={t('routines.namePlaceholder')}
            onChange={(change) => set({ name: change.target.value })}
          />
        </Field>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-xs font-medium text-fg-secondary">
            {t('routines.when')}
          </legend>
          <WhenFields draft={draft} automation={routine} onChange={set} />
        </fieldset>
        <Field label={t('routines.instruction')} error={touched ? errors.instruction : undefined}>
          <Textarea
            autoGrow
            minRows={3}
            value={draft.prompt}
            placeholder={t('routines.instructionPlaceholder')}
            onChange={(change) => set({ prompt: change.target.value })}
          />
        </Field>
        {draft.triggerKind === 'schedule' ? (
          <Fold title={t('automations:form.advanced')} level={3} className="gap-1 pl-0">
            <MissedFields
              value={draft.schedule}
              onChange={(patch) => set({ schedule: { ...draft.schedule, ...patch } })}
            />
          </Fold>
        ) : null}
        {routine ? <RoutineHost routine={routine} /> : null}
      </div>
      {replaced ? (
        <p role="alert" className="text-sm text-fg-secondary">
          {t('automations:form.triggerReplaced')}
        </p>
      ) : null}
      <div className="-mx-5 flex justify-end gap-2 px-5 pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          {routine ? t('common:actions.save') : t('routines.create')}
        </Button>
      </div>
    </form>
  );
}
