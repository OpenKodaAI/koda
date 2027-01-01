import { CircleHelp, MessageSquare, Play } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent, Task } from '@/domain';
import { Button } from '@/design-system/primitives';
import { fadeUp, useVariants } from '@/design-system/motion';
import { waitingText } from '../lib/waiting';
import { defaultState } from '../lib/workflow';
import { editTask } from '../store/task-commands';
import { useStates } from '../store/use-team-workflow';

export interface WaitingBannerProps {
  task: Task;
  agent: Agent | undefined;
}

/** "Waiting on you", raised like a request in the chat (R5771), with the reason and the two ways to unblock. */
export function WaitingBanner({ task, agent }: WaitingBannerProps) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const states = useStates();
  const variants = useVariants(fadeUp);
  const chat = task.links.find((link) => link.kind === 'conversation');

  return (
    <motion.section
      variants={variants}
      initial="hidden"
      animate="visible"
      aria-label={t('waiting.title')}
      className="flex flex-col gap-2.5 rounded-xl bg-raised p-3 shadow-float"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-fg [&_svg]:text-warning">
        <CircleHelp strokeWidth={1.75} className="size-4" aria-hidden />
        {agent ? t('waiting.titleAgent', { name: agent.name }) : t('waiting.title')}
      </div>
      <p className="text-sm break-words whitespace-pre-wrap text-fg">
        {waitingText(task, t) ?? t('waiting.fallback')}
      </p>
      <div className="flex flex-wrap gap-2">
        {chat ? (
          <Button
            size="sm"
            variant="primary"
            icon={<MessageSquare strokeWidth={1.75} />}
            onClick={() => navigate(chat.href)}
          >
            {t('waiting.reply', { name: chat.label })}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={chat ? 'secondary' : 'primary'}
          icon={<Play strokeWidth={1.75} />}
          onClick={() =>
            void editTask(task.id, {
              stateId: defaultState(states, 'in-progress').id,
              waitingReason: null,
            })
          }
        >
          {t('waiting.unblock')}
        </Button>
      </div>
    </motion.section>
  );
}
