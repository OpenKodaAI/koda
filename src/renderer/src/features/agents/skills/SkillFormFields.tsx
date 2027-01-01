import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Field, Input, Textarea } from '@/design-system/primitives';
import { slugify } from '../lib/skills';
import type { SkillFormState } from './use-skill-form';
import { SkillFilesField } from './SkillFilesField';
import { SkillInstructionsField } from './SkillInstructionsField';
import { SkillScopeField } from './SkillScopeField';
import { SkillToolsField } from './SkillToolsField';

export interface SkillFormFieldsProps {
  state: SkillFormState;
  agents: Agent[];
}

/** Every editable field of a skill, top to bottom in the order people fill them. */
export function SkillFormFields({ state, agents }: SkillFormFieldsProps) {
  const { t } = useTranslation('agents');
  const { form, errors, change } = state;
  const error = (key?: string) => (key ? t(`skills.errors.${key}`) : undefined);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('skills.editor.title')} error={error(errors.title)}>
          <Input
            value={form.title}
            onChange={(event) => state.setTitle(event.target.value)}
            placeholder={t('skills.editor.titlePlaceholder')}
          />
        </Field>
        <Field
          label={t('skills.editor.name')}
          error={error(errors.name)}
          hint={errors.name ? undefined : t('skills.editor.nameHint')}
        >
          <Input
            value={form.name}
            onChange={(event) => state.setName(event.target.value)}
            placeholder={slugify(t('skills.editor.titlePlaceholder'))}
            spellCheck={false}
            className="font-mono text-xs"
          />
        </Field>
      </div>
      <Field
        label={t('skills.editor.description')}
        error={error(errors.description)}
        hint={errors.description ? undefined : t('skills.editor.descriptionHint')}
      >
        <Textarea
          value={form.description}
          onChange={(event) => change({ description: event.target.value })}
          minRows={2}
          maxRows={5}
          placeholder={t('skills.editor.descriptionPlaceholder')}
        />
      </Field>
      <SkillInstructionsField
        value={form.instructions}
        onChange={(instructions) => change({ instructions })}
      />
      <SkillScopeField
        value={form}
        onChange={state.setPlacement}
        agents={agents}
        error={errors.agentId}
      />
      <SkillToolsField value={form.tools} onChange={(tools) => change({ tools })} />
      <SkillFilesField value={form.files} onChange={(files) => change({ files })} />
    </div>
  );
}
