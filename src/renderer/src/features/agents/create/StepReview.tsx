import { Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { Badge, Button, Checkbox, KeyValue } from '@/design-system/primitives';
import { useModelViews } from '@/services';
import { formatTokens } from '@/shared/lib/format';
import type { CreationForm, CreationStep, StepErrors } from '../lib/creation';
import { librarySkills } from '../lib/skills';
import { estimateTokens } from '../lib/tokens';
import { AgentEffortPill } from '../common/AgentEffortPill';
import { AgentModelIcon } from '../common/AgentModelIcon';
import { useSkillLibrary } from '../skills/use-skill-library';
import { ReadingSummary } from '../common/ReadingSummary';
import { StepHeading } from './StepHeading';

export interface StepReviewProps {
  form: CreationForm;
  errors: StepErrors;
  onEditStep: (step: CreationStep) => void;
  /** "Also save as a template" — saved with the agent when it is created. */
  saveAsTemplate: boolean;
  onSaveAsTemplateChange: (value: boolean) => void;
}

function Block({
  title,
  step,
  onEdit,
  children,
}: {
  title: string;
  step: CreationStep;
  onEdit: (step: CreationStep) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('agents');
  return (
    <section className="rounded-lg border border-line bg-surface">
      <header className="flex h-10 items-center justify-between border-b border-line pr-1.5 pl-3">
        <h3 className="text-sm font-medium">{title}</h3>
        <Button
          size="sm"
          variant="ghost"
          icon={<Pencil strokeWidth={1.75} />}
          onClick={() => onEdit(step)}
        >
          {t('common:actions.edit')}
        </Button>
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

export function StepReview({
  form,
  errors,
  onEditStep,
  saveAsTemplate,
  onSaveAsTemplateChange,
}: StepReviewProps) {
  const { t, i18n } = useTranslation('agents');
  const models = useModelViews();
  const model = models.data?.find((item) => item.id === form.modelId);
  const tools = form.tools.filter((tool) => tool.access !== 'off');
  const library = librarySkills(useSkillLibrary().skills);
  const skills = [
    ...form.skills.map((skill) => ({ key: skill.name, title: skill.title })),
    ...library
      .filter((skill) => !form.disabledSkills.includes(skill.name))
      .map((skill) => ({ key: skill.id, title: skill.title })),
  ];
  const problems = Object.values(errors);

  return (
    <div>
      <StepHeading title={t('create.review.title')} />
      {problems.length > 0 ? (
        <p className="mb-4 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-sm text-danger">
          {t('create.review.fix')}
        </p>
      ) : null}
      <div className="flex flex-col gap-3">
        <Block title={t('create.steps.identity')} step="identity" onEdit={onEditStep}>
          <KeyValue
            items={[
              { label: t('identity.name'), value: form.name || '—' },
              { label: t('identity.role'), value: form.role || '—' },
              { label: t('identity.description'), value: form.description || '—' },
            ]}
          />
        </Block>
        <Block title={t('create.steps.brain')} step="brain" onEdit={onEditStep}>
          <KeyValue
            items={[
              {
                label: t('model.model'),
                value: (
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <AgentModelIcon modelId={form.modelId} providerId={form.providerId} />
                    <span className="truncate">{model?.name ?? form.modelId}</span>
                  </span>
                ),
              },
              {
                label: t('model.effort'),
                value: <AgentEffortPill effort={form.effort} size="md" />,
              },
              {
                label: t('instructions.title'),
                value: t('instructions.tokens', {
                  value: formatTokens(estimateTokens(form.instructions), i18n.language),
                }),
              },
            ]}
          />
        </Block>
        <Block title={t('create.steps.abilities')} step="abilities" onEdit={onEditStep}>
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              {tools.length === 0 ? (
                <span className="text-fg-muted">{t('create.review.noTools')}</span>
              ) : null}
              {tools.map((tool) => (
                <Badge key={tool.integrationId} size="md">
                  <BrandIcon brand={tool.integrationId} size={12} label={null} />
                  {brandLabel(tool.integrationId)}
                  <span className="text-fg-muted">· {t(`tools.access.${tool.access}`)}</span>
                </Badge>
              ))}
            </div>
            <p className="text-fg-secondary">
              {skills.length === 0
                ? t('create.review.noSkills')
                : t('create.review.skills', {
                    count: skills.length,
                    list: skills.map((skill) => skill.title).join(', '),
                  })}
            </p>
            <span className="text-xs text-fg-muted">
              {t('create.review.knowledge', { count: form.knowledge.length })}
            </span>
            {form.knowledge.map((item) => (
              <ReadingSummary key={item.id} item={item} name />
            ))}
            {form.knowledge.some((item) => item.readImages === 'model' || item.transcribeMedia) && (
              <p className="text-xs text-fg-secondary">{t('indexing.charge')}</p>
            )}
          </div>
        </Block>
      </div>
      <div className="mt-5 px-1">
        <Checkbox
          checked={saveAsTemplate}
          onCheckedChange={(value) => onSaveAsTemplateChange(value === true)}
          label={t('create.review.saveAsTemplate')}
          description={t('create.review.saveAsTemplateHint')}
        />
      </div>
    </div>
  );
}
