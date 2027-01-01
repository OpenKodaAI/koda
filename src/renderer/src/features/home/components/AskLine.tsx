import { ArrowUp, ListPlus } from 'lucide-react';
import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, IconButton, Input, toast } from '@/design-system/primitives';
import type { Agent } from '@/domain';
import { askAgent } from '@/features/chat';
import { runCommand } from '@/services';
import { platform } from '@/shared/lib/platform';

export interface AskLineProps {
  /** Who answers: the lead of the team. Without one the line writes tasks. */
  lead: Agent | undefined;
}

/**
 * The one line of the screen: say it to the lead, or make it a task (⌘↵). Everything else on Home
 * is there to be read.
 */
export function AskLine({ lead }: AskLineProps) {
  const { t } = useTranslation('home');
  const navigate = useNavigate();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const typed = text.trim();

  const run = async (work: () => Promise<boolean>) => {
    if (!typed || busy) return;
    setBusy(true);
    if (await work().catch(() => false)) setText('');
    setBusy(false);
  };
  const ask = (to: Agent) =>
    run(async () => {
      const route = await askAgent(to.id, typed);
      if (route) void navigate(route);
      return route !== undefined;
    });
  const addTask = () =>
    run(async () => {
      const task = await runCommand('tasks.create', {
        title: typed.slice(0, 200),
        ...(typed.length > 200 ? { description: typed } : {}),
        ...(lead ? { assigneeAgentId: 'lead' as const } : {}),
      });
      toast({
        title: t('ask.added', { key: task.key }),
        description: task.title,
        tone: 'success',
        action: { label: t('common:actions.open'), onClick: () => navigate(`/tasks/${task.id}`) },
      });
      field.current?.focus();
      return true;
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void (lead ? ask(lead) : addTask());
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
    if (event.key !== 'Enter' || !mod) return;
    event.preventDefault();
    void addTask();
  };

  return (
    <form onSubmit={submit}>
      <Input
        ref={field}
        size="lg"
        value={text}
        maxLength={4000}
        disabled={busy}
        aria-label={lead ? t('ask.label', { name: lead.name }) : t('ask.task')}
        placeholder={lead ? t('ask.label', { name: lead.name }) : t('ask.first')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        containerClassName="h-15 gap-3"
        className="text-xl placeholder:text-fg-muted"
        leading={
          lead ? <AgentAvatar agent={lead} size={34} showStatus={false} label={null} /> : undefined
        }
        trailing={
          <span className="flex shrink-0 items-center gap-1.5">
            {typed ? (
              <Button
                size="sm"
                variant={lead ? 'secondary' : 'primary'}
                className="animate-fade-in"
                icon={<ListPlus strokeWidth={1.75} />}
                onClick={() => void addTask()}
              >
                {t('ask.task')}
              </Button>
            ) : (
              <IconButton
                label={t('actions.newTask')}
                onClick={() => void navigate('/tasks?new=1')}
              >
                <ListPlus strokeWidth={1.75} />
              </IconButton>
            )}
            {typed && lead ? (
              <IconButton
                type="submit"
                variant="primary"
                className="animate-scale-in"
                label={t('ask.send')}
              >
                <ArrowUp strokeWidth={2} />
              </IconButton>
            ) : null}
          </span>
        }
      />
    </form>
  );
}
