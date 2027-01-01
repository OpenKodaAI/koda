import { CircleStop, Play, UserRoundSearch } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, Task } from '@/domain';
import { Button } from '@/design-system/primitives';
import { useLeadAgent } from '@/services';
import { parseEvent } from '../lib/history';
import { closedStatuses } from '../lib/meta';
import { editTask, onTask } from '../store/task-commands';

export interface RunControlProps {
  task: Task;
  agent: Agent | undefined;
}

/** Whether a run works on the task now, or waits for an answer. */
const isLive = (task: Task) => ['working', 'waiting'].includes(task.development?.run?.state ?? '');

/** The lead could not choose, and nobody was assigned since (L17 §4.2). */
export function routingFailed(task: Task): boolean {
  if (task.assigneeAgentId) return false;
  const last = task.events.find((event) =>
    ['routing-failed', 'assigned'].includes(parseEvent(event).kind),
  );
  return last !== undefined && parseEvent(last).kind === 'routing-failed';
}

/** Start or stop the agent, and what is missing before one can work (L17 §4.3). */
export function RunControl({ task, agent }: RunControlProps) {
  const { t } = useTranslation('tasks');
  const lead = useLeadAgent();
  const [busy, setBusy] = useState(false);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };

  if (isLive(task)) {
    const run = task.development?.run;
    const waits = run?.waiting && run.waiting !== 'answer' ? run.waiting : 'waiting';
    const text = run?.state === 'waiting' ? (`run.${waits}` as const) : 'run.working';
    return (
      <Row text={t(text, { name: agent?.name ?? t('unknownAgent') })}>
        <Button
          size="sm"
          icon={<CircleStop strokeWidth={1.75} />}
          disabled={busy}
          onClick={() => void act(() => onTask(task.id, 'tasks.stop', {}))}
        >
          {t('common:actions.stop')}
        </Button>
      </Row>
    );
  }
  if (closedStatuses.has(task.status)) return null;
  if (task.assigneeAgentId) {
    return (
      <Row text={t('run.idle', { name: agent?.name ?? t('unknownAgent') })}>
        <Button
          size="sm"
          icon={<Play strokeWidth={1.75} />}
          disabled={busy}
          onClick={() => void act(() => onTask(task.id, 'tasks.start', {}))}
        >
          {t('run.start')}
        </Button>
      </Row>
    );
  }
  const failed = routingFailed(task);
  return (
    <Row text={t(failed ? 'run.routingFailed' : 'run.nobody')} warning={failed}>
      {lead ? (
        <Button
          size="sm"
          variant={failed ? 'secondary' : 'ghost'}
          icon={<UserRoundSearch strokeWidth={1.75} />}
          disabled={busy}
          onClick={() => void act(() => editTask(task.id, { assigneeAgentId: 'lead' }))}
        >
          {t('newTask.letLead', { name: lead.name })}
        </Button>
      ) : null}
    </Row>
  );
}

function Row({
  text,
  warning,
  children,
}: {
  text: string;
  warning?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center gap-2">
      <p className={`min-w-0 flex-1 text-xs ${warning ? 'text-warning' : 'text-fg-muted'}`}>
        {text}
      </p>
      {children}
    </div>
  );
}
