import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Task } from '@/domain';
import { toast } from '@/design-system/primitives';
import { parseEvent } from '../lib/history';
import { eventState } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { undoMove } from '../store/task-commands';
import { useStates } from '../store/use-team-workflow';

/** Says when a rule moves the open task, with Undo for as long as the Core would accept it. */
export function useMoveToast(task: Task | undefined): void {
  const { t } = useTranslation('tasks');
  const states = useStates();
  const nameOf = useStateName();
  const seen = useRef<{ taskId: string; ids: Set<string> } | undefined>(undefined);
  useEffect(() => {
    if (!task) {
      seen.current = undefined;
      return;
    }
    const known = seen.current?.taskId === task.id ? seen.current.ids : undefined;
    const fresh = known ? task.events.filter((event) => !known.has(event.id)) : [];
    seen.current = { taskId: task.id, ids: new Set(task.events.map((event) => event.id)) };
    const move = fresh.find((event) => event.undoable && event.via);
    if (!move) return;
    const parsed = parseEvent(move);
    const state = parsed.kind === 'status' ? eventState(parsed.stateId, states) : undefined;
    if (!state) return;
    toast({
      title: t('automation.moved', { state: nameOf(state), event: t(`via.${move.via}`) }),
      action: { label: t('automation.undo'), onClick: () => void undoMove(move.id) },
    });
  }, [task, states, nameOf, t]);
}
