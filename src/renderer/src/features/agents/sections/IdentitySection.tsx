import { useTranslation } from 'react-i18next';
import { Field, Input, Textarea } from '@/design-system/primitives';
import { useDraft } from '../store/draft-context';
import { MascotStudio } from '../common/MascotStudio';
import { SectionFrame } from './SectionFrame';

export function IdentitySection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const set = useDraft((state) => state.set);
  const original = useDraft((state) => state.original);

  return (
    <SectionFrame section="identity">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label={t('identity.name')}
          error={draft.name.trim() ? undefined : t('create.errors.nameRequired')}
        >
          <Input
            value={draft.name}
            maxLength={40}
            onChange={(event) => set('name', event.target.value)}
          />
        </Field>
        <Field label={t('identity.role')}>
          <Input value={draft.role} onChange={(event) => set('role', event.target.value)} />
        </Field>
      </div>
      <Field label={t('identity.description')} info={t('identity.descriptionHint')}>
        <Textarea
          autoGrow
          minRows={2}
          value={draft.description}
          onChange={(event) => set('description', event.target.value)}
        />
      </Field>

      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('identity.look')}</h3>
        <MascotStudio
          value={draft.mascot}
          onChange={(mascot) => set('mascot', mascot)}
          name={draft.name}
          agent={original}
        />
      </div>
    </SectionFrame>
  );
}
