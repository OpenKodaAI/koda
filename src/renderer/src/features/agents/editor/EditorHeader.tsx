import {
  ArrowLeft,
  BookmarkPlus,
  Copy,
  MessageSquare,
  Ellipsis,
  Pause,
  Play,
  Share,
  Trash2,
} from 'lucide-react';
import { ExportAgent } from '../imports/AgentTransfer';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  Button,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  StatusDot,
  toast,
  Tooltip,
} from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { useAgentLive } from '@/shared/agents';
import { moodTone } from '../lib/moods';
import { ownSkills } from '../lib/skills';
import { TemplateNameDialog } from '../list/TemplateNameDialog';
import { useSaveTemplate } from '../list/use-save-template';
import type { EditorSection } from '../lib/sections';
import { legacyEntityId, runCommand, type FormLike } from '@/services';
import { useDraft } from '../store/draft-context';
import type { AgentDraft } from '../store/draft-store';
import { DeleteAgentDialog } from '../sections/DeleteAgentDialog';
import { useSkillLibrary } from '../skills/use-skill-library';
import { InlineName } from './InlineName';
import { roleLabel } from '@/shared/lib/role-label';

export interface EditorHeaderProps {
  onSelectSection: (section: EditorSection) => void;
}

export function EditorHeader({ onSelectSection }: EditorHeaderProps) {
  const { t } = useTranslation('agents');
  const navigate = useNavigate();
  const draft = useDraft((state) => state.draft);
  const original = useDraft((state) => state.original);
  const setField = useDraft((state) => state.set);
  const apply = useDraft((state) => state.apply);
  const paused = original.state === 'paused';
  // What the agent is doing now (by its saved id), with the draft's record as the fallback.
  const live = useAgentLive({ ...draft, id: original.id });
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const library = useSkillLibrary();
  const saveTemplate = useSaveTemplate();

  // Saves what is on screen, unsaved edits included: the user is looking at it.
  const saveAsTemplate = (name: string) => {
    void saveTemplate({ form: draftForm(draft, ownSkills(library.skills, original.id)) }, name);
  };

  // `agents.duplicate` (L10 §5.3) copies the saved agent; the Core picks the "copy" name.
  const duplicate = async () => {
    const copy = await runCommand('agents.duplicate', { id: original.coreId }).catch(
      () => undefined,
    );
    if (!copy) return;
    toast({ tone: 'success', title: t('editor.duplicated', { name: copy.name }) });
    void navigate(`/agents/${legacyEntityId(copy.id)}?section=identity`);
  };

  // The agent's DM by its real id: `conversations.create` of a DM opens the existing one (L06 §4.1).
  const openChat = async () => {
    const dm = await runCommand('conversations.create', {
      kind: 'dm',
      agentIds: [original.coreId],
    }).catch(() => undefined);
    if (dm) void navigate(`/chat/${legacyEntityId(dm.id)}`);
  };

  // Pause and resume apply at once: the new state and `rev` join the saved copy, edits are kept.
  const togglePaused = async () => {
    const path = paused ? 'agents.resume' : 'agents.pause';
    const next = await runCommand(path, { id: original.coreId }).catch(() => undefined);
    if (!next) return;
    apply((agent) => ({ ...agent, state: next.state, rev: next.rev }));
    toast({
      title: t(paused ? 'editor.resumed' : 'editor.pausedToast', { name: draft.name }),
    });
  };

  return (
    <header className="flex shrink-0 items-center gap-4 border-b border-line px-6 py-4 max-sm:gap-3">
      <Tooltip content={t('editor.backToAgents')} side="bottom">
        <IconButton
          label={t('editor.backToAgents')}
          onClick={() => void navigate('/agents')}
          className="-mr-2 -ml-2"
        >
          <ArrowLeft strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
      <button
        type="button"
        onClick={() => onSelectSection('identity')}
        aria-label={t('editor.editLook')}
        className="rounded-xl outline-none focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Mascot spec={draft.mascot} mood={paused ? 'sleeping' : live.mood} size={56} />
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <InlineName value={draft.name} onChange={(name) => setField('name', name)} />
          <span className="min-w-0 truncate text-sm text-fg-muted">{roleLabel(draft.role)}</span>
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-sm text-fg-secondary">
          <StatusDot
            tone={paused ? 'neutral' : moodTone[live.mood]}
            label={paused ? t('list.paused') : t(`common:mood.${live.mood}`)}
            className="shrink-0"
          />
          <span className="truncate">
            {paused ? t('list.paused') : (live.activity ?? t(`common:mood.${live.mood}`))}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          icon={<MessageSquare strokeWidth={1.75} />}
          onClick={() => void openChat()}
          aria-label={t('actions.chat')}
        >
          {/* On a phone the state of the agent needs the room more than the word. */}
          <span className="max-sm:hidden">{t('actions.chat')}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Copy strokeWidth={1.75} />}
          onClick={() => void duplicate()}
          aria-label={t('common:actions.duplicate')}
        >
          {/* Icon only when the window is narrow, so the name keeps its room. */}
          <span className="hidden xl:inline">{t('common:actions.duplicate')}</span>
        </Button>
        <Menu
          align="end"
          trigger={
            <IconButton label={t('common:actions.more')} size="md">
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          <MenuItem
            icon={<BookmarkPlus strokeWidth={1.75} />}
            onSelect={() => setSavingTemplate(true)}
          >
            {t('editor.saveTemplate')}
          </MenuItem>
          <MenuItem
            icon={paused ? <Play strokeWidth={1.75} /> : <Pause strokeWidth={1.75} />}
            onSelect={() => void togglePaused()}
          >
            {paused ? t('common:actions.resume') : t('common:actions.pause')}
          </MenuItem>
          <MenuItem icon={<Share strokeWidth={1.75} />} onSelect={() => setExporting(true)}>
            {t('transfer.export')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            tone="danger"
            icon={<Trash2 strokeWidth={1.75} />}
            onSelect={() => setDeleting(true)}
          >
            {t('common:actions.delete')}
          </MenuItem>
        </Menu>
      </div>
      {exporting && <ExportAgent id={original.coreId} close={() => setExporting(false)} />}
      <DeleteAgentDialog open={deleting} onOpenChange={setDeleting} />
      <TemplateNameDialog
        open={savingTemplate}
        onOpenChange={setSavingTemplate}
        title={t('templates.saveTitle')}
        description={t('templates.saveDescription', { name: draft.name })}
        initialName={draft.name}
        confirmLabel={t('templates.saveAction')}
        onSubmit={saveAsTemplate}
      />
    </header>
  );
}

/** The editor's draft as a creation form, for "Save as template" (what is on screen). */
function draftForm(draft: AgentDraft, skills: FormLike['skills']): FormLike {
  return {
    templateId: null,
    name: draft.name,
    role: draft.role,
    description: draft.description,
    mascot: draft.mascot,
    providerId: draft.providerId,
    modelId: draft.modelId,
    effort: draft.effort,
    instructions: draft.instructions,
    tools: draft.tools,
    skills,
    disabledSkills: draft.disabledSkills,
    knowledge: draft.knowledge,
  };
}
