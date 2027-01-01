import { useTranslation } from 'react-i18next';
import { Field, Input, Textarea } from '@/design-system/primitives';
import { LookChoice } from '../common/LookChoice';
import { useDraft } from '../store/draft-context';
import { SectionFrame } from './SectionFrame';

export function IdentitySection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const set = useDraft((state) => state.set);

  return (
    <SectionFrame section="identity" untitled>
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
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
      <Field label={t('create.what')}>
        <Textarea
          autoGrow
          minRows={2}
          value={draft.description}
          onChange={(event) => set('description', event.target.value)}
        />
      </Field>

      <LookChoice value={draft.mascot} onChange={(mascot) => set('mascot', mascot)} />
    </SectionFrame>
  );
}
