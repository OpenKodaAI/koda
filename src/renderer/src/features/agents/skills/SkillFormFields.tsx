import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Field, Fold, Input, Textarea } from '@/design-system/primitives';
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
  const extras = form.tools.length + form.files.length;
  const error = (key?: string) => (key ? t(`skills.errors.${key}`) : undefined);

  return (
    <div className="flex flex-col gap-7">
      <div className="flex flex-col gap-1">
        <Field label={t('skills.editor.title')} error={error(errors.title)}>
          <Input
            size="lg"
            value={form.title}
            onChange={(event) => state.setTitle(event.target.value)}
            placeholder={t('skills.editor.titlePlaceholder')}
          />
        </Field>
        {/* The name follows the title; agents and people call the skill by it. */}
        <Field
          label={<span className="sr-only">{t('skills.editor.name')}</span>}
          error={error(errors.name)}
        >
          <Input
            value={form.name}
            onChange={(event) => state.setName(event.target.value)}
            placeholder={slugify(t('skills.editor.titlePlaceholder'))}
            spellCheck={false}
            leading={<span className="font-mono text-xs">@/</span>}
            className="font-mono text-xs"
          />
        </Field>
      </div>
      <Field
        label={t('skills.editor.description')}
        error={error(errors.description)}
        info={t('skills.editor.descriptionHint')}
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
      <div className="flex flex-col">
        <SkillScopeField
          value={form}
          onChange={state.setPlacement}
          agents={agents}
          error={error(errors.agentId)}
        />
        <Fold
          title={t('skills.editor.extras')}
          value={extras > 0 ? String(extras) : undefined}
          level={3}
          className="gap-6 pl-0"
        >
          <SkillToolsField value={form.tools} onChange={(tools) => change({ tools })} />
          <SkillFilesField value={form.files} onChange={(files) => change({ files })} />
        </Fold>
      </div>
    </div>
  );
}
