import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MemoryEntry } from '@/domain';
import { changedFields } from '@/shared/lib/edits';
import { MemoryHistory } from './MemoryHistory';
import {
  Checkbox,
  Button,
  Dialog,
  Field,
  Input,
  Select,
  Textarea,
} from '@/design-system/primitives';
import { memoryKinds } from '../lib/memory';

type Fields = Pick<MemoryEntry, 'title' | 'content' | 'kind'>;
type Input = Fields & { scope: 'workspace' | 'agent' };
export interface MemoryDialogProps {
  /** Entry to edit, or null to add a new one. */
  entry: MemoryEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `patch` is what changed since the form was opened (R5448). */
  onSave: (entry: Input, patch: Partial<Fields>) => Promise<unknown>;
}

export function MemoryDialog({ entry, open, onOpenChange, onSave }: MemoryDialogProps) {
  const { t } = useTranslation('agents');
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={entry ? t('memory.editTitle') : t('memory.addTitle')}
      description={t('memory.dialogHint')}
      closeLabel={t('common:actions.close')}
    >
      {open ? (
        <MemoryForm
          key={entry?.id ?? 'new'}
          entry={entry}
          onCancel={() => onOpenChange(false)}
          onSave={onSave}
        />
      ) : null}
      {open && entry && <MemoryHistory id={entry.id} close={() => onOpenChange(false)} />}
    </Dialog>
  );
}

function MemoryForm({
  entry,
  onCancel,
  onSave,
}: {
  entry: MemoryEntry | null;
  onCancel: () => void;
  /** `patch` is what changed since the form was opened (R5448). */
  onSave: (entry: Input, patch: Partial<Fields>) => Promise<unknown>;
}) {
  const { t } = useTranslation('agents');
  const [opened] = useState<Fields>({
    title: entry?.title ?? '',
    content: entry?.content ?? '',
    kind: entry?.kind ?? 'fact',
  });
  const [title, setTitle] = useState(opened.title);
  const [content, setContent] = useState(opened.content);
  const [kind, setKind] = useState(opened.kind);
  const [shared, share] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const canShare = !entry && (kind === 'fact' || kind === 'preference');
  const valid = !busy && title.trim().length > 0 && content.trim().length > 0;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const fields = { title: title.trim(), content: content.trim(), kind };
        const patch = changedFields(opened, fields);
        if (entry && Object.keys(patch).length === 0) return onCancel();
        setBusy(true);
        void onSave({ ...fields, scope: shared && canShare ? 'workspace' : 'agent' }, patch)
          .then(() => onCancel())
          .catch(() => {
            fail(true);
            setBusy(false);
          });
      }}
    >
      <Field label={t('memory.titleLabel')}>
        <Input
          maxLength={120}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t('memory.titlePlaceholder')}
        />
      </Field>
      <Field label={t('memory.contentLabel')}>
        <Textarea
          autoGrow
          minRows={3}
          maxLength={4000}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          placeholder={t('memory.contentPlaceholder')}
        />
      </Field>
      {canShare && (
        <Checkbox
          label={t('recall.workspace')}
          checked={shared}
          onCheckedChange={(v) => share(v === true)}
        />
      )}
      {error && <p role="alert">{t('library.failed')}</p>}
      <Field label={t('memory.kindLabel')}>
        <Select
          value={kind}
          onValueChange={setKind}
          options={memoryKinds.map((value) => ({ value, label: t(`memory.kinds.${value}`) }))}
        />
      </Field>
      <div className="-mx-5 mt-1 flex justify-end gap-2 border-t border-line px-5 pt-3">
        <Button variant="ghost" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={!valid}>
          {t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}
