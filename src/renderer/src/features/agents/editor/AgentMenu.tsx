import { Archive, BookmarkPlus, Copy, Ellipsis, Pause, Play, Share, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { IconButton, Menu, MenuItem, MenuSeparator, toast } from '@/design-system/primitives';
import { legacyEntityId, runCommand, type FormLike } from '@/services';
import { ExportAgent } from '../imports/AgentTransfer';
import { ownSkills } from '../lib/skills';
import { TemplateNameDialog } from '../list/TemplateNameDialog';
import { useSaveTemplate } from '../list/use-save-template';
import { ArchiveAgentDialog } from '../sections/ArchiveAgentDialog';
import { DeleteAgentDialog } from '../sections/DeleteAgentDialog';
import { useSkillLibrary } from '../skills/use-skill-library';
import { useDraft } from '../store/draft-context';
import type { AgentDraft } from '../store/draft-store';

type Dialog = 'export' | 'template' | 'archive' | 'delete';

/** What can be done with the whole agent, the rare and the final last. */
export function AgentMenu() {
  const { t } = useTranslation('agents');
  const navigate = useNavigate();
  const draft = useDraft((state) => state.draft);
  const original = useDraft((state) => state.original);
  const apply = useDraft((state) => state.apply);
  const paused = original.state === 'paused';
  const [dialog, setDialog] = useState<Dialog>();
  const dialogProps = (name: Dialog) => ({
    open: dialog === name,
    onOpenChange: (open: boolean) => setDialog(open ? name : undefined),
  });
  const library = useSkillLibrary();
  const saveTemplate = useSaveTemplate();

  // `agents.duplicate` (L10 §5.3) copies the saved agent; the Core picks the "copy" name.
  const duplicate = async () => {
    const copy = await runCommand('agents.duplicate', { id: original.coreId }).catch(
      () => undefined,
    );
    if (!copy) return;
    toast({ tone: 'success', title: t('editor.duplicated', { name: copy.name }) });
    void navigate(`/agents/${legacyEntityId(copy.id)}?section=identity`);
  };

  // Pause and resume apply at once: the new state and `rev` join the saved copy, edits are kept.
  const togglePaused = async () => {
    const path = paused ? 'agents.resume' : 'agents.pause';
    const next = await runCommand(path, { id: original.coreId }).catch(() => undefined);
    if (!next) return;
    apply((agent) => ({ ...agent, state: next.state, rev: next.rev }));
    toast({ title: t(paused ? 'editor.resumed' : 'editor.pausedToast', { name: draft.name }) });
  };

  return (
    <>
      <Menu
        align="end"
        trigger={
          <IconButton label={t('common:actions.more')}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        <MenuItem
          icon={paused ? <Play strokeWidth={1.75} /> : <Pause strokeWidth={1.75} />}
          onSelect={() => void togglePaused()}
        >
          {paused ? t('common:actions.resume') : t('common:actions.pause')}
        </MenuItem>
        <MenuItem icon={<Copy strokeWidth={1.75} />} onSelect={() => void duplicate()}>
          {t('common:actions.duplicate')}
        </MenuItem>
        <MenuItem icon={<BookmarkPlus strokeWidth={1.75} />} onSelect={() => setDialog('template')}>
          {t('editor.saveTemplate')}
        </MenuItem>
        <MenuItem icon={<Share strokeWidth={1.75} />} onSelect={() => setDialog('export')}>
          {t('transfer.export')}
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<Archive strokeWidth={1.75} />} onSelect={() => setDialog('archive')}>
          {t('danger.archiveAction')}
        </MenuItem>
        <MenuItem
          tone="danger"
          icon={<Trash2 strokeWidth={1.75} />}
          onSelect={() => setDialog('delete')}
        >
          {t('common:actions.delete')}
        </MenuItem>
      </Menu>
      {dialog === 'export' ? (
        <ExportAgent id={original.coreId} close={() => setDialog(undefined)} />
      ) : null}
      <ArchiveAgentDialog {...dialogProps('archive')} />
      <DeleteAgentDialog {...dialogProps('delete')} />
      <TemplateNameDialog
        {...dialogProps('template')}
        title={t('templates.saveTitle')}
        description={t('templates.saveDescription', { name: draft.name })}
        initialName={draft.name}
        confirmLabel={t('templates.saveAction')}
        // Saves what is on screen, unsaved edits included: the user is looking at it.
        onSubmit={(name) =>
          void saveTemplate(
            { form: draftForm(draft, ownSkills(library.skills, original.id)) },
            name,
          )
        }
      />
    </>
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
