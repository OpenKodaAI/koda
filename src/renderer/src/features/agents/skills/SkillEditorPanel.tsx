import { CopyPlus, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Skill } from '@/domain';
import { Retry } from '../common/Retry';
import { saveSkill } from './skill-commands';
import { skillView, useSkillLibrary } from './use-skill-library';
import { useQuery, errorCode, type AgentView, type OutputOf } from '@/services';
import {
  Button,
  ConfirmDialog,
  Drawer,
  DrawerClose,
  IconButton,
  toast,
} from '@/design-system/primitives';
import type { SkillPlacement } from '../lib/skills';
import { useSkillsStore, type SkillEditorTarget } from '../store/skills-store';
import { DeleteSkillDialog } from './DeleteSkillDialog';
import { SkillHistory } from './SkillHistory';
import { SkillExternalEdits } from './SkillExternalEdits';
import { SkillFormFields } from './SkillFormFields';
import { SkillMenu } from './SkillMenu';
import { SkillReadView } from './SkillReadView';
import { SkillTile } from './SkillTile';
import { useSkillActions } from './use-skill-actions';
import { useSkillForm } from './use-skill-form';
import { useSkillMeta } from './use-skill-meta';

export interface SkillEditorPanelProps {
  target: SkillEditorTarget;
  open: boolean;
  agents: AgentView[];
}

const globalPlacement: SkillPlacement = { scope: 'global' };

/** Right drawer that creates, edits or (for built-in skills) shows one skill. */
export function SkillEditorPanel(props: SkillEditorPanelProps) {
  const library = useSkillLibrary();
  const id = props.target.kind === 'edit' ? props.target.id : '';
  const current = useQuery('skills.get', { id }, { enabled: !!id });
  const { t } = useTranslation('agents');
  const close = useSkillsStore((s) => s.closeEditor);
  if (id && !current.data)
    return (
      <Drawer
        title={t('skills.title')}
        open={props.open}
        closeLabel={t('common:actions.close')}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {current.status === 'loading' ? t('skills.loading') : <Retry retry={current.refetch} />}
      </Drawer>
    );
  return (
    <SkillEdit
      {...props}
      skills={library.skills}
      latest={current.data ? skillView(current.data) : undefined}
      edits={current.data?.externalEdits ?? []}
      reload={current.refetch}
    />
  );
}

function SkillEdit({
  target,
  open,
  agents,
  skills,
  latest,
  edits,
  reload,
}: SkillEditorPanelProps & {
  skills: Skill[];
  latest: Skill | undefined;
  edits: OutputOf<'skills.get'>['externalEdits'];
  reload: () => Promise<void>;
}) {
  const { t } = useTranslation('agents');
  const closeEditor = useSkillsStore((s) => s.closeEditor);
  const [skill] = useState(latest);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const state = useSkillForm(
    skill,
    target.kind === 'new' ? target.placement : globalPlacement,
    skills,
  );
  const actions = useSkillActions(agents);
  const meta = useSkillMeta(agents);
  const [discarding, setDiscarding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const builtIn = skill?.source === 'built-in';
  const editable = !builtIn;

  const requestClose = () => (editable && state.dirty ? setDiscarding(true) : closeEditor());

  const onSave = async () => {
    state.submit();
    if (!state.valid || saving) return;
    setSaving(true);
    try {
      const next = await saveSkill(state.form, skill);
      closeEditor();
      toast({
        tone: 'success',
        title: t(skill ? 'skills.toast.saved' : 'skills.toast.created', { title: next.title }),
      });
    } catch (e) {
      setError(errorCode(e) === 'db.conflict' ? 'library.conflict' : 'library.failed');
    } finally {
      setSaving(false);
    }
  };
  const title = skill?.title || state.form.title || t('skills.editor.newTitle');
  const subtitle = skill ? meta(skill) : t('skills.editor.newHint');

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(next) => (next ? undefined : requestClose())}
        title={title}
        width={580}
        closeLabel={t('common:actions.close')}
        bodyClassName="px-6 py-5"
        header={
          <header className="flex items-center gap-3.5 border-b border-line px-6 pt-5 pb-4">
            <SkillTile skill={skill ?? undefined} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-lg font-medium">{title}</span>
              <span className="truncate text-sm text-fg-secondary">{subtitle}</span>
            </div>
            <DrawerClose asChild>
              <IconButton label={t('common:actions.close')} size="sm" className="-mr-1 self-start">
                <X strokeWidth={1.75} />
              </IconButton>
            </DrawerClose>
          </header>
        }
        footer={
          <>
            {skill ? (
              <span className="mr-auto">
                <SkillMenu
                  skill={skill}
                  agents={agents}
                  dirty={state.dirty}
                  onDuplicate={() => actions.duplicate(skill)}
                  onCopyToAgent={(agentId) => actions.copyToAgent(skill, agentId)}
                  onMove={(agentId) => {
                    actions.move(
                      skill,
                      agentId ? { scope: 'agent', agentId } : { scope: 'global' },
                    );
                  }}
                  onDelete={() => setDeleting(true)}
                />
              </span>
            ) : null}
            {builtIn && skill ? (
              <Button
                variant="primary"
                icon={<CopyPlus strokeWidth={1.75} />}
                onClick={() => actions.duplicate(skill)}
              >
                {t('skills.editor.customise')}
              </Button>
            ) : (
              <>
                <Button variant="ghost" onClick={requestClose}>
                  {t('common:actions.cancel')}
                </Button>
                <Button
                  variant="primary"
                  onClick={onSave}
                  disabled={saving || (skill !== undefined && !state.dirty)}
                >
                  {skill ? t('common:actions.save') : t('skills.editor.create')}
                </Button>
              </>
            )}
          </>
        }
      >
        <SkillNotice skill={skill} latest={latest} error={error} reload={reload} />
        {skill && latest && (
          <SkillExternalEdits
            id={skill.id}
            version={latest.version}
            edits={edits}
            dirty={state.dirty}
            reload={reload}
          />
        )}
        {skill && <SkillHistory id={skill.id} dirty={state.dirty} />}
        {builtIn && skill ? (
          <SkillReadView skill={skill} />
        ) : (
          <SkillFormFields state={state} agents={agents} />
        )}
      </Drawer>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={t('skills.discard.title')}
        description={t('skills.discard.description')}
        confirmLabel={t('common:actions.discard')}
        cancelLabel={t('skills.discard.keep')}
        closeLabel={t('common:actions.close')}
        tone="danger"
        onConfirm={() => {
          setDiscarding(false);
          closeEditor();
        }}
      />
      <DeleteSkillDialog
        skill={skill}
        agents={agents}
        open={deleting}
        onOpenChange={setDeleting}
        onConfirm={() => {
          if (skill) actions.destroy(skill);
          setDeleting(false);
        }}
      />
    </>
  );
}

function SkillNotice({
  skill,
  latest,
  error,
  reload,
}: {
  skill?: Skill;
  latest?: Skill;
  error: string;
  reload: () => Promise<void>;
}) {
  const { t } = useTranslation('agents');
  return (
    <>
      {' '}
      {(error || skill?.version !== latest?.version) && (
        <div role="alert" className="mb-4 text-sm text-danger">
          {t(error || 'library.conflict')}
          {skill && (
            <Button
              size="sm"
              onClick={() =>
                void reload().then(() => useSkillsStore.getState().openSkill(skill.id))
              }
            >
              {t('library.reload')}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
