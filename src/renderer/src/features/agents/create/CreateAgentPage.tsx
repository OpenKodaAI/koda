import { ArrowLeft, ArrowRight, Bot, Check, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  ConfirmDialog,
  Button,
  IconButton,
  Page,
  PageBody,
  PageHeader,
  Stepper,
} from '@/design-system/primitives';
import { randomMascot } from '@/design-system/mascots';
import type { CoreAgentDraft } from '@/services';
import { useTemplates } from '../store/use-templates';
import { formFromDraft, visitedUpTo } from '../lib/draft-form';
import { usePageTab } from '@/shared/layout';
import {
  applyTemplate,
  creationSteps,
  emptyForm,
  firstInvalidStep,
  validateStep,
  type CreationForm,
  type CreationStep,
} from '../lib/creation';
import { useAgentList } from '../store/use-agents';
import { CreatePreview } from './CreatePreview';
import { CreateStepBody } from './CreateStepBody';
import { CreateSuccess } from './CreateSuccess';
import { useCreateAgent } from './use-create-agent';
import { useCreationReactions } from './use-creation-reactions';
import { useRevealInvalid } from './use-reveal-invalid';
import { useSkillSeeder } from './use-skill-seeder';

export function CreateAgentPage() {
  const { t } = useTranslation('agents');
  usePageTab({ title: t('create.title'), icon: <Bot strokeWidth={1.75} /> });
  const [params] = useSearchParams();
  const templates = useTemplates();
  const agents = useAgentList();
  const navigate = useNavigate();

  const [form, setForm] = useState<CreationForm>(() =>
    emptyForm(randomMascot(`new-${Date.now()}`)),
  );
  const [appliedTemplate, setAppliedTemplate] = useState<string | null>(null);
  const [step, setStep] = useState<CreationStep>('start');
  const [visited, setVisited] = useState<Set<CreationStep>>(() => new Set(['start']));
  const [showErrors, setShowErrors] = useState(false);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [fresh, setFresh] = useState(false);
  const [saveAsTemplate, setSaveAsTemplate] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const revealInvalid = useRevealInvalid({ root: fields, viewport, footer });
  // Resume this client's open draft on entry (L10 §9), unless a template was asked for or the
  // user already moved on from the first step.
  const started = useRef(false);
  useEffect(() => {
    started.current = step !== 'start';
  }, [step]);
  const resume = (draft: CoreAgentDraft) => {
    if (params.get('template') || started.current) return false;
    setForm((current) => formFromDraft(draft.form, current, new Date().toISOString()));
    setStep(draft.step);
    setVisited(visitedUpTo(draft.step));
    return true;
  };
  const { create, created, draftSaved, hasDraft, discard } = useCreateAgent(form, step, resume);
  const [startingOver, setStartingOver] = useState(false);
  const startOver = async () => {
    const next = { form: emptyForm(randomMascot(`new-${Date.now()}`)), step: 'start' as const };
    if (!(await discard(next))) return;
    viewport.current?.scrollTo({ top: 0 });
    setForm(next.form);
    setStep(next.step);
    setVisited(new Set(['start']));
    setShowErrors(false);
    setSaveAsTemplate(false);
  };
  const seed = useSkillSeeder();
  const { reaction, signal } = useCreationReactions(form);

  // Pre-fill from ?template= once the templates arrive (adjusting state during render).
  const templateParam = params.get('template');
  const takenNames = (agents.data ?? []).map((agent) => agent.name);
  if (templateParam && templateParam !== appliedTemplate && templates.data && agents.data) {
    const template = templates.data.find((item) => item.id === templateParam);
    setAppliedTemplate(templateParam);
    if (template) {
      setForm((current) => applyTemplate(current, template, seed, takenNames));
      setStep('identity');
      setFresh(true);
      setVisited(new Set(['start', 'identity']));
    }
  }

  const errors = showErrors ? validateStep(step, form, takenNames) : {};
  const index = creationSteps.indexOf(step);

  const goTo = (next: CreationStep, options: { fresh?: boolean } = {}) => {
    viewport.current?.scrollTo({ top: 0 });
    setDirection(creationSteps.indexOf(next) < index ? -1 : 1);
    setFresh(options.fresh ?? false);
    setShowErrors(false);
    setStep(next);
    setVisited((current) => new Set(current).add(next));
  };

  const next = () => {
    if (step === 'review') {
      // Something earlier is missing: open that step with its errors showing.
      const invalid = firstInvalidStep(form, takenNames);
      if (invalid) {
        goTo(invalid);
        setShowErrors(true);
        signal('invalid');
        revealInvalid();
        return;
      }
      void create(form, { saveAsTemplate });
      return;
    }
    if (Object.keys(validateStep(step, form, takenNames)).length > 0) {
      setShowErrors(true);
      signal('invalid');
      revealInvalid();
      return;
    }
    goTo(creationSteps[index + 1]!);
  };

  const patch = (changes: Partial<CreationForm>) =>
    setForm((current) => ({ ...current, ...changes }));

  return (
    <Page className="relative">
      <PageHeader
        title={t('create.title')}
        icon={<Bot strokeWidth={1.75} />}
        actions={
          <>
            {hasDraft && !created && (
              <Button variant="ghost" size="sm" onClick={() => setStartingOver(true)}>
                {t('create.startOver')}
              </Button>
            )}
            <IconButton label={t('common:actions.close')} onClick={() => navigate('/agents')}>
              <X strokeWidth={1.75} />
            </IconButton>
          </>
        }
      />
      <PageBody maxWidth="lg" className="flex flex-col gap-8 pb-0" viewportRef={viewport}>
        <Stepper
          label={t('create.stepsLabel')}
          current={step}
          onStepClick={(id) => visited.has(id as CreationStep) && goTo(id as CreationStep)}
          steps={creationSteps.map((id) => ({ id, label: t(`create.steps.${id}`) }))}
        />
        <div className="flex flex-col gap-10 lg:flex-row lg:items-start lg:justify-between">
          <div ref={fields} className="flex w-full max-w-[560px] min-w-0 flex-col gap-8">
            <CreateStepBody
              step={step}
              form={form}
              errors={errors}
              onChange={patch}
              onReplace={setForm}
              onApplyTemplate={() => {
                signal('applied');
                goTo('identity', { fresh: true });
              }}
              onEditStep={goTo}
              direction={direction}
              fresh={fresh}
              saveAsTemplate={saveAsTemplate}
              onSaveAsTemplateChange={setSaveAsTemplate}
            />
            <div
              ref={footer}
              className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-line bg-canvas py-4"
            >
              {index > 0 ? (
                <Button
                  variant="ghost"
                  icon={<ArrowLeft strokeWidth={1.75} />}
                  onClick={() => goTo(creationSteps[index - 1]!)}
                >
                  {t('common:actions.back')}
                </Button>
              ) : (
                <Button asChild variant="ghost">
                  <Link to="/agents">{t('common:actions.cancel')}</Link>
                </Button>
              )}
              <span className="flex-1 text-xs text-fg-muted" role="status">
                {draftSaved ? t('create.draftSaved') : null}
              </span>
              <span className="text-xs text-fg-muted tabular">
                {t('create.stepOf', { current: index + 1, total: creationSteps.length })}
              </span>
              <Button
                variant="primary"
                onClick={next}
                iconRight={step === 'review' ? undefined : <ArrowRight strokeWidth={1.75} />}
                icon={step === 'review' ? <Check strokeWidth={1.75} /> : undefined}
              >
                {step === 'review' ? t('create.create') : t('common:actions.next')}
              </Button>
            </div>
          </div>
          <CreatePreview form={form} reaction={reaction} />
        </div>
      </PageBody>
      {created ? <CreateSuccess agent={created} /> : null}
      <ConfirmDialog
        open={startingOver}
        onOpenChange={setStartingOver}
        title={t('create.startOverTitle')}
        description={t('create.startOverBody')}
        confirmLabel={t('create.startOver')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={startOver}
      />
    </Page>
  );
}
