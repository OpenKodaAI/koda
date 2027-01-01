import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, Dialog, toast } from '@/design-system/primitives';
import { newCommandKey, runCommand, type AgentView } from '@/services';
import { blankDraft, draftProblem, toCreate, type AutomationDraft } from '../lib/draft';
import { nameFromPrompt } from '../lib/name';
import { templateDraft, type TemplateId } from '../lib/templates';
import { offerLaunchAtLogin } from '../store/login-offer';
import { useAutomationsView } from '../store/view-store';
import { AutomationForm } from './AutomationForm';
import { storedTriggerLabel } from './stored-trigger-label';
import { TemplateGrid } from './TemplateGrid';

export interface NewAutomationDialogProps {
  agents: AgentView[];
}

/** Templates first, then the same form as the detail page in one column. */
export function NewAutomationDialog({ agents }: NewAutomationDialogProps) {
  const { t } = useTranslation('automations');
  const navigate = useNavigate();
  const open = useAutomationsView((state) => state.newOpen);
  const template = useAutomationsView((state) => state.newTemplate);
  const trigger = useAutomationsView((state) => state.newTrigger);
  const setOpen = useAutomationsView((state) => state.setNewOpen);
  const [draft, setDraft] = useState<AutomationDraft | null>(null);
  const [pending, setPending] = useState(false);
  // One key for one draft: Create pressed again after a lost answer makes no second one.
  const [key, setKey] = useState(newCommandKey);
  const problem = draft ? draftProblem(draft.name.trim() ? draft : { ...draft, name: '-' }) : null;
  const lead = agents[0]?.coreId ?? '';
  const [seenTemplate, setSeenTemplate] = useState<TemplateId | null>(null);

  const [startedWith, setStartedWith] = useState(false);

  if (open && template && template !== seenTemplate) {
    setSeenTemplate(template);
    setDraft(templateDraft(template, t, lead));
  }

  if (open && trigger && !startedWith) {
    setStartedWith(true);
    setDraft({ ...blankDraft(lead), triggerKind: trigger });
  }

  const close = () => {
    setOpen(false);
    setDraft(null);
    setSeenTemplate(null);
    setStartedWith(false);
    setKey(newCommandKey());
  };

  const submit = async () => {
    if (!draft || problem || pending) return;
    const name = draft.name.trim() || nameFromPrompt(draft.prompt) || t('newDialog.untitled');
    const named = { ...draft, name };
    setPending(true);
    try {
      const created = await runCommand('automations.create', {
        ...toCreate(named, storedTriggerLabel(named)),
        idempotencyKey: key,
      });
      toast({ title: t('toast.created', { name: created.name }), tone: 'success' });
      void offerLaunchAtLogin(created);
      close();
      navigate(`/automations/${created.id}`);
    } catch {
      // The data layer said why. The draft stays open, and a changed draft is another command.
      setKey(newCommandKey());
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      title={draft ? draft.name || t('newDialog.title') : t('templates.title')}
      size="lg"
      busy={pending}
      closeLabel={t('common:actions.close')}
      footer={
        draft ? (
          <>
            <Button
              variant="ghost"
              icon={<ArrowLeft strokeWidth={1.75} />}
              disabled={pending}
              onClick={() => setDraft(null)}
            >
              {t('newDialog.back')}
            </Button>
            <span role="status" className="mr-auto truncate px-2 text-xs text-fg-muted">
              {problem ? t(problem) : null}
            </span>
            <Button variant="ghost" onClick={close}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={problem !== null}
              loading={pending}
              onClick={() => void submit()}
            >
              {t('newDialog.create')}
            </Button>
          </>
        ) : undefined
      }
    >
      {draft ? (
        <AutomationForm
          draft={draft}
          onChange={(patch) =>
            setDraft((current) => (current ? { ...current, ...patch } : current))
          }
          agents={agents}
          className="pt-1"
        />
      ) : (
        <TemplateGrid onPick={(id) => setDraft(templateDraft(id, t, lead))} />
      )}
    </Dialog>
  );
}
