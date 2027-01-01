import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { errorCode, runCommand, useDataLayer, type OutputOf } from '@/services';
import { useDates } from '@/shared/preferences';
import { useSkillsStore } from '../store/skills-store';

type Edit = OutputOf<'skills.get'>['externalEdits'][number];

/** Changes that a program or a person made in a working copy of the skill (L12 §5.6, §9). */
export function SkillExternalEdits({
  id,
  version,
  edits,
  dirty,
  reload,
}: {
  id: string;
  /** The version that the skill has now. */
  version: number | undefined;
  edits: readonly Edit[];
  /** The form has changes of its own: an answer opens the skill again and would drop them. */
  dirty: boolean;
  reload: () => Promise<void>;
}) {
  const desktop = useDataLayer().target === 'desktop';
  if (!desktop) return null;
  return edits.map((edit) => (
    <ExternalEdit
      key={edit.root}
      id={id}
      version={version}
      edit={edit}
      dirty={dirty}
      reload={reload}
    />
  ));
}

function ExternalEdit({
  id,
  version,
  edit,
  dirty,
  reload,
}: {
  id: string;
  version: number | undefined;
  edit: Edit;
  dirty: boolean;
  reload: () => Promise<void>;
}) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const older = edit.version !== version;

  async function answer(accept: boolean) {
    setBusy(true);
    setFailed('');
    try {
      await runCommand('skills.resolveExternalEdit', { skillId: id, root: edit.root, accept });
      // The drawer starts again from the skill as it is now, not from the copy it had.
      await reload();
      useSkillsStore.getState().openSkill(id);
    } catch (error) {
      setFailed(
        ['db.conflict', 'guardrail.denied', 'import.invalid'].includes(errorCode(error) ?? '')
          ? 'skills.external.unfit'
          : 'skills.external.failed',
      );
      setBusy(false);
    }
  }

  return (
    <section
      aria-label={t('skills.external.title')}
      className="mb-4 flex flex-col gap-2 rounded-md border border-line bg-surface p-3 text-sm"
    >
      <p className="font-medium">{t('skills.external.title')}</p>
      <p className="break-words text-fg-secondary">
        {t('skills.external.body', { folder: edit.root, time: dates.dateTime(edit.detectedAt) })}
      </p>
      <p className="text-fg-secondary">
        {t(older ? 'skills.external.older' : 'skills.external.hint')}
      </p>
      {failed && (
        <p role="alert" className="text-danger">
          {t(failed)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || dirty || older} onClick={() => void answer(true)}>
          {t('skills.external.keep')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || dirty}
          onClick={() => void answer(false)}
        >
          {t('skills.external.discard')}
        </Button>
      </div>
    </section>
  );
}
