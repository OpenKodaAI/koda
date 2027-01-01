import { useEffect, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import { toast } from '@/design-system/primitives';
import { useTranslation } from 'react-i18next';
import {
  agentExtras,
  isValidationError,
  legacyEntityId,
  readQuery,
  runCommand,
  toAgentView,
  toCoreForm,
  type AgentView,
  type CoreAgentDraft,
} from '@/services';
import type { CreationForm } from '../lib/creation';

/** The success moment stays short: the editor opens right after. */
const CELEBRATE_MS = 1200;
/** The open draft is saved after this much idle time (L10 §4.2, L30 §5.9 row 7). */
export const DRAFT_IDLE_MS = 1_000;

type DraftId = CoreAgentDraft['id'];

/**
 * Saves the creation form as this client's open draft (`agents.saveDraft`) once the user has
 * paused for a second. Nothing is saved before the first change. Returns the draft's id, which
 * `agents.create` clears.
 */
function useDraftAutosave(
  form: CreationForm,
  complete: (form: CreationForm) => CreationForm,
  stopped: boolean,
) {
  const draftIdRef = useRef<DraftId | undefined>(undefined);
  const initial = useRef(form);
  const completeRef = useRef(complete);
  useEffect(() => {
    completeRef.current = complete;
  });
  const pending = useRef<Promise<void> | undefined>(undefined);
  const [saved, setSaved] = useState<CreationForm | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (stopped || form === initial.current) return;
    const timer = window.setTimeout(() => {
      const id = draftIdRef.current;
      pending.current = runCommand('agents.saveDraft', {
        ...(id ? { id } : {}),
        // The Core keeps the steps of L10 §4.2; the page has one.
        step: 'identity',
        form: toCoreForm({
          ...completeRef.current(form),
          knowledge: form.knowledge.filter((item) => !item.grant && !item.uploadId),
        }),
      }).then(
        (saved) => {
          draftIdRef.current = saved.id;
          setOpen(true);
          setSaved(form);
        },
        // A draft is a convenience: a refused one is not worth a message.
        () => undefined,
      );
    }, DRAFT_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [form, stopped]);
  /** Forgets the draft. `next` is what the page shows then, and is no draft until it changes. */
  const discard = async (next: CreationForm) => {
    await pending.current;
    const id = draftIdRef.current;
    if (id && !(await runCommand('agents.discardDraft', { id }).catch(() => undefined)))
      return false;
    draftIdRef.current = undefined;
    initial.current = next;
    setOpen(false);
    return true;
  };
  return {
    ...{ draftIdRef, pending, discard, setOpen },
    /** There is a draft to go back to, also one of an earlier visit. */
    hasDraft: open,
    draftSaved: saved === form,
  };
}

/**
 * On entry, reads this client's open draft (`agents.draft`, L10 §2, §9) and offers it to
 * `resume`; when taken, the autosave keeps updating that draft instead of opening another.
 */
function useResumeDraft(
  draftIdRef: RefObject<DraftId | undefined>,
  resume: ((draft: CoreAgentDraft) => boolean) | undefined,
  onResumed: () => void,
) {
  const resumeRef = useRef(resume);
  const resumed = useRef(onResumed);
  useEffect(() => {
    resumeRef.current = resume;
    resumed.current = onResumed;
  });
  useEffect(() => {
    if (!resumeRef.current) return;
    let live = true;
    void readQuery('agents.draft', {}).then(
      (draft) => {
        if (!live || !draft || !resumeRef.current?.(draft)) return;
        draftIdRef.current = draft.id;
        resumed.current();
      },
      // No draft to resume is the same as none.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [draftIdRef]);
}

/**
 * Creates the agent in the Core (`agents.create`, L10 §5.2), plays the success moment, then opens its editor. The form is kept as a draft meanwhile.
 */
export function useCreateAgent(
  form: CreationForm,
  /** Fills in what the user left to the page (the default model). */
  complete: (form: CreationForm) => CreationForm = (current) => current,
  resume?: (draft: CoreAgentDraft) => boolean,
) {
  const { t } = useTranslation('agents');
  const navigate = useNavigate();
  const [created, setCreated] = useState<AgentView | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const { draftIdRef, pending, draftSaved, hasDraft, discard, setOpen } = useDraftAutosave(
    form,
    complete,
    busy || created !== null,
  );

  const create = async (current: CreationForm) => {
    if (busy) return;
    setBusy(true);
    await pending.current;
    const name = current.name.trim();
    const row = await runCommand('agents.create', {
      form: toCoreForm(current),
      ...(draftIdRef.current ? { draftId: draftIdRef.current } : {}),
    }).catch((error: unknown) => {
      // The data layer toasts every refusal but a validation one (the form was checked here).
      if (isValidationError(error))
        toast({ tone: 'danger', title: t('editor.saveFailed', { name }) });
      return undefined;
    });
    setBusy(false);
    if (!row) return;
    const id = legacyEntityId(row.id);
    const agent = toAgentView(row, agentExtras(row.id));
    setCreated(agent);
    toast({
      tone: 'success',
      title: t('create.toastTitle', { name: agent.name }),
      description: t('create.toastBody'),
    });
    timer.current = window.setTimeout(
      () => void navigate(`/agents/${id}?section=overview`),
      CELEBRATE_MS,
    );
  };

  useResumeDraft(draftIdRef, resume, () => setOpen(true));

  return { create, created, busy, draftSaved, hasDraft, discard };
}
