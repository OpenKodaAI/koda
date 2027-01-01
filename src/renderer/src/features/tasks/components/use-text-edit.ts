import { useRef, useState } from 'react';
import type { TaskView } from '@/services';
import { editTask } from '../store/task-commands';

export interface TextEdit {
  /** What the user is typing; null while the field shows the saved text. */
  draft: string | null;
  /** Someone else changed the text since the user began. */
  changed: boolean;
  saving: boolean;
  begin: () => void;
  change: (text: string) => void;
  cancel: () => void;
  save: () => Promise<void>;
}

/**
 * Edits the title or the description. What was typed is never lost: a refusal keeps it, what was
 * typed while a save was on its way stays in the field, and a text that changed elsewhere meanwhile
 * is only replaced by a second save, after the user was told.
 */
export function useTextEdit(task: TaskView, field: 'title' | 'description'): TextEdit {
  const saved = task[field];
  const [draft, setDraft] = useState<string | null>(null);
  /** The saved text the user knows about. */
  const [known, setKnown] = useState(saved);
  const [told, setTold] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Asked for while a save was on its way: it goes once that one has answered. */
  const queued = useRef(false);
  const typed = useRef<string | null>(null);
  const changed = draft !== null && !saving && (told || saved !== known);

  const put = (text: string | null) => {
    typed.current = text;
    setDraft(text);
  };
  const close = () => {
    put(null);
    setTold(false);
  };
  const begin = () => {
    if (draft !== null) return;
    setKnown(saved);
    put(saved);
  };
  const save = async () => {
    if (draft === null) return;
    if (saving) {
      queued.current = true;
      return;
    }
    let next = draft.trim();
    if ((field === 'title' && !next) || next === saved) return close();
    if (saved !== known) {
      setKnown(saved);
      setTold(true);
      return;
    }
    setSaving(true);
    setTold(false);
    let version: number | false = task.version;
    do {
      queued.current = false;
      version = await editTask(task.id, { [field]: next }, version);
      const now = typed.current;
      if (version === false) break;
      if (now === null || now.trim() === next) {
        close();
        break;
      }
      setKnown(next);
      // A title has to have a text; an empty one waits in the field.
      if (field === 'title' && !now.trim()) break;
      next = queued.current ? now.trim() : next;
    } while (queued.current);
    setSaving(false);
  };
  return {
    draft,
    changed,
    saving,
    begin,
    change: (text) => {
      if (draft === null) setKnown(saved);
      put(text);
    },
    cancel: close,
    save,
  };
}
