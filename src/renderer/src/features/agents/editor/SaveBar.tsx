import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { Button, toast } from '@/design-system/primitives';
import { duration, ease } from '@/design-system/tokens';
import { useHotkey } from '@/shared/hooks/use-hotkey';
import { useReducedMotion } from '@/shared/preferences';
import { errorCode, errorParams, isValidationError, loadAgentView } from '@/services';
import { saveAgentEdit } from '../store/agent-writes';
import { useDraftStore } from '../store/draft-context';
import { changedKeys, isDirty } from '../store/draft-store';
import { TrustFolderDialog } from '../storage/TrustFolderDialog';

/**
 * Floating "Unsaved changes · Discard · Save" bar that slides in while the draft is dirty. Save
 * sends the changed keys with the `rev` the edit started from (`agents.update`, L30 §5.9 row 4);
 * when someone else saved first the bar turns into "Changed elsewhere · Reload · Overwrite".
 */
export function SaveBar() {
  const { t } = useTranslation('agents');
  const store = useDraftStore();
  const dirty = useStore(store, isDirty);
  const count = useStore(store, (state) => changedKeys(state).length);
  const reduced = useReducedMotion();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  /** The folder outside the workspace that the save waits for (L10 §5.5). */
  const [folder, setFolder] = useState<{ path: string; files: string }>();

  const save = async (rev: number) => {
    const state = store.getState();
    if (!isDirty(state) || saving) return;
    const { draft, original } = state;
    setSaving(true);
    try {
      // The bar shows a conflict itself, and asks about a folder: no second notice (toast).
      const saved = await saveAgentEdit(draft, changedKeys(state), rev, original, {
        conflictNotice: false,
        handled: ['folder.untrusted'],
      });
      const committed = store.getState().commit();
      if (saved) store.getState().rebase({ ...committed, rev: saved.rev, state: saved.state });
      setConflict(false);
      toast({ tone: 'success', title: t('editor.saved', { name: draft.name }), id: 'agent-saved' });
    } catch (error) {
      const { path = '', files = '' } = errorParams(error) ?? {};
      if (errorCode(error) === 'db.conflict') setConflict(true);
      else if (errorCode(error) === 'folder.untrusted')
        setFolder({ path: String(path), files: String(files) });
      else if (isValidationError(error))
        toast({ tone: 'danger', title: t('editor.saveFailed', { name: draft.name }) });
    } finally {
      setSaving(false);
    }
  };
  const commit = () => void save(store.getState().original.rev);
  useHotkey('mod+s', commit);

  /** The Core's latest copy of this agent (undefined when it was deleted meanwhile). */
  const latest = () => loadAgentView(store.getState().original.id);

  const reload = async () => {
    const agent = await latest();
    if (agent) store.getState().rebase(agent, false);
    setConflict(false);
  };

  const overwrite = async () => {
    const agent = await latest();
    if (!agent) return;
    store.getState().rebase(agent);
    setConflict(false);
    await save(agent.rev);
  };

  return (
    <>
      {folder ? (
        <TrustFolderDialog
          {...folder}
          onTrusted={() => {
            setFolder(undefined);
            commit();
          }}
          onClose={() => setFolder(undefined)}
        />
      ) : null}
      <AnimatePresence>
        {dirty ? (
          <motion.div
            initial={{ opacity: 0, y: reduced ? 0 : 16 }}
            animate={{ opacity: 1, y: 0, transition: { duration: duration.slow, ease: ease.out } }}
            exit={{ opacity: 0, y: reduced ? 0 : 8, transition: { duration: duration.fast } }}
            className="pointer-events-none absolute inset-x-0 bottom-5 z-10 flex justify-center px-6"
          >
            <div
              role="status"
              className="pointer-events-auto flex items-center gap-3 rounded-xl bg-overlay py-2 pr-2 pl-4 shadow-md"
            >
              <span
                className={
                  conflict
                    ? 'size-1.5 rounded-full bg-danger-mark'
                    : 'size-1.5 rounded-full bg-warning-mark'
                }
                aria-hidden
              />
              {conflict ? (
                <>
                  <span className="text-sm" title={t('editor.changedElsewhereHint')}>
                    {t('editor.changedElsewhere')}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => void reload()}>
                    {t('editor.reload')}
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => void overwrite()}>
                    {t('editor.overwrite')}
                  </Button>
                </>
              ) : (
                <>
                  <span className="text-sm">{t('editor.unsavedCount', { count })}</span>
                  <Button size="sm" variant="ghost" onClick={() => store.getState().discard()}>
                    {t('common:actions.discard')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    kbd={['mod', 'S']}
                    onClick={commit}
                    disabled={saving}
                  >
                    {t('common:actions.save')}
                  </Button>
                </>
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
