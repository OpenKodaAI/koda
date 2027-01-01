import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { randomMascot } from '@/design-system/mascots';
import { useModelDefaults, useProviderViews, type CoreAgentDraft } from '@/services';
import { formFromDraft } from '../lib/draft-form';
import {
  applyTemplate,
  completeForm,
  emptyForm,
  validateForm,
  type CreationForm,
} from '../lib/creation';
import { suggestName } from '../lib/names';
import { useAgentList } from '../store/use-agents';
import { useTemplates } from '../store/use-templates';
import { useCreateAgent } from './use-create-agent';
import { useSkillSeeder } from './use-skill-seeder';

const blankForm = () => emptyForm(randomMascot(`new-${Date.now()}`));

/** The model new agents think with (L04 §5.8), from the accounts that are connected. */
function useDefaultModel() {
  const providers = useProviderViews().data;
  const defaults = useModelDefaults().data;
  return useMemo(() => {
    const owner = providers?.find((provider) =>
      provider.models.some((model) => model.id === defaults?.chat),
    );
    if (!owner || !defaults?.chat) return undefined;
    return { providerId: owner.id, modelId: defaults.chat, effort: defaults.effort };
  }, [providers, defaults]);
}

/**
 * The form of a new agent. What the user leaves alone is filled in: a free name, the default model,
 * and a role and instructions written from what the agent does.
 */
export function useCreationForm() {
  const { t } = useTranslation('agents');
  const [params] = useSearchParams();
  const templates = useTemplates();
  const agents = useAgentList();
  const seed = useSkillSeeder();
  const defaultModel = useDefaultModel();
  const [form, setForm] = useState<CreationForm>(blankForm);
  /** The user, a template or a draft chose the model: the default no longer moves it. */
  const [chosen, setChosen] = useState(false);
  const taken = useMemo(() => (agents.data ?? []).map((agent) => agent.name), [agents.data]);

  // The first name comes with the list of names that are taken (adjusting state during render).
  const [named, setNamed] = useState(false);
  const [suggested, setSuggested] = useState('');
  if (!named && agents.data) {
    setNamed(true);
    setSuggested(suggestName(taken));
  }

  const complete = useCallback(
    (current: CreationForm): CreationForm => ({
      ...current,
      ...(chosen ? {} : defaultModel),
      name: current.name || suggested,
    }),
    [chosen, defaultModel, suggested],
  );
  const shown = useMemo(() => complete(form), [complete, form]);
  const starters = useMemo(
    () => ({
      role: t('create.role'),
      instructions: (what: string) => t('create.starter', { what }),
    }),
    [t],
  );
  const finished = useMemo(() => completeForm(shown, starters), [shown, starters]);

  const touched = useRef(false);
  const patch = (changes: Partial<CreationForm>) => {
    touched.current = true;
    if (changes.modelId) setChosen(true);
    // A name that was cleared on purpose stays empty.
    if (changes.name === '') setSuggested('');
    setForm((current) => ({ ...current, ...changes }));
  };

  const use = (template: Parameters<typeof applyTemplate>[1]) => {
    touched.current = true;
    setChosen(Boolean(template.modelId));
    setForm((current) => applyTemplate(current, template, seed, taken));
  };
  // Pre-fill from ?template= once the templates arrive (adjusting state during render).
  const wanted = params.get('template');
  const [applied, setApplied] = useState<string | null>(null);
  if (wanted && wanted !== applied && templates.data && agents.data) {
    setApplied(wanted);
    const template = templates.data.find((item) => item.id === wanted);
    if (template) {
      setChosen(Boolean(template.modelId));
      setForm((current) => applyTemplate(current, template, seed, taken));
    }
  }

  // This client's open draft comes back (L10 §9), unless a template was asked for or the user
  // already started.
  const resume = (draft: CoreAgentDraft) => {
    if (wanted || touched.current) return false;
    setChosen(true);
    setForm((current) => formFromDraft(draft.form, current, new Date().toISOString()));
    return true;
  };
  const { discard, ...creation } = useCreateAgent(form, complete, resume);
  const startOver = async () => {
    const next = blankForm();
    if (!(await discard(next))) return false;
    touched.current = false;
    setChosen(false);
    setSuggested(suggestName(taken));
    setForm(next);
    return true;
  };

  const [checked, setChecked] = useState(false);
  const errors = validateForm(shown, taken);

  return {
    ...creation,
    form: shown,
    /** With everything that the page writes by itself. */
    finished,
    errors: checked ? errors : {},
    patch,
    use,
    startOver,
    /** Creates the agent; false when something is missing, which then shows. */
    submit: () => {
      if (Object.keys(errors).length > 0) {
        setChecked(true);
        return false;
      }
      void creation.create(finished);
      return true;
    },
  };
}
