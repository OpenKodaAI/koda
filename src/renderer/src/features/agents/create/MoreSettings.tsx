import { useTranslation } from 'react-i18next';
import { Field, Fold, Skeleton } from '@/design-system/primitives';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { resolveModelEffort } from '@/features/providers';
import { useModelViews } from '@/services';
import { EffortControl } from '../common/EffortControl';
import { InstructionsEditor } from '../common/InstructionsEditor';
import { KnowledgeBlock } from '../common/KnowledgeBlock';
import { AgentModelIcon } from '../common/AgentModelIcon';
import { ModelPicker } from '../common/ModelPicker';
import { ToolGrantRow } from '../common/ToolGrantRow';
import { useConnectedGrants } from '../common/use-connected-grants';
import { hasInstructions, type CreationForm, type FormErrors } from '../lib/creation';
import { SkillChoice } from './SkillChoice';

export interface MoreSettingsProps {
  form: CreationForm;
  /** What the agent will be told, also while the user wrote nothing. */
  instructions: string;
  errors: FormErrors;
  onChange: (changes: Partial<CreationForm>) => void;
}

/** What is already chosen for a new agent. Each line says what, and opens to change it. */
export function MoreSettings({ form, instructions, errors, onChange }: MoreSettingsProps) {
  const { t } = useTranslation('agents');
  const model = useModelViews().data?.find((item) => item.id === form.modelId);
  const tools = useConnectedGrants(form.tools, (next) => onChange({ tools: next }));
  const on = tools.rows.filter(({ grant }) => grant.access !== 'off');

  return (
    <div className="flex flex-col">
      <Fold
        key={errors.modelId ? 'model-missing' : 'model'}
        defaultOpen={Boolean(errors.modelId)}
        title={t('model.model')}
        value={
          <span className="flex items-center gap-2" data-model={form.modelId}>
            <AgentModelIcon modelId={form.modelId} providerId={form.providerId} />
            {model?.name ?? form.modelId}
          </span>
        }
      >
        <Field
          label={t('model.model')}
          error={errors.modelId ? t(`create.errors.${errors.modelId}`) : undefined}
        >
          <ModelPicker
            value={{ providerId: form.providerId, modelId: form.modelId }}
            onChange={(choice) => {
              onChange({ ...choice, effort: form.effort });
              // L04 §5.6: round the chosen level to the new model's ladder (toast when adjusted).
              void resolveModelEffort(choice.modelId, form.effort).then((effort) => {
                if (effort !== form.effort) onChange({ effort });
              });
            }}
          />
        </Field>
        <EffortControl
          value={form.effort}
          modelId={form.modelId}
          onChange={(effort) =>
            onChange({ effort, modelId: form.modelId, providerId: form.providerId })
          }
        />
      </Fold>
      <Fold
        title={t('instructions.title')}
        value={hasInstructions(form) ? t('create.ownWords') : t('create.auto')}
      >
        <InstructionsEditor
          value={form.instructions || instructions}
          onChange={(value) => onChange({ instructions: value })}
          minHeightClassName="h-64"
        />
      </Fold>
      <Fold
        title={t('sections.tools')}
        value={
          on.length === 0 ? (
            t('create.none')
          ) : (
            <span className="flex items-center gap-2.5 text-fg">
              {on.map(({ grant, brand, name }) => (
                <span key={grant.integrationId} role="img" aria-label={name ?? brandLabel(brand)}>
                  <BrandIcon brand={brand} size={16} label={null} />
                </span>
              ))}
            </span>
          )
        }
        className="gap-0"
      >
        {tools.loading ? <Skeleton lines={3} /> : null}
        {tools.rows.map((row) => (
          <ToolGrantRow key={row.grant.integrationId} {...row} onChange={tools.change} />
        ))}
        {!tools.loading && tools.rows.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('create.noTools')}</p>
        ) : null}
      </Fold>
      <SkillChoice form={form} onChange={onChange} />
      <Fold title={t('sections.knowledge')} value={form.knowledge.length || t('create.none')}>
        <KnowledgeBlock
          size="sm"
          items={form.knowledge}
          wizardModelId={form.modelId}
          onChange={(knowledge) => onChange({ knowledge })}
        />
      </Fold>
    </div>
  );
}
