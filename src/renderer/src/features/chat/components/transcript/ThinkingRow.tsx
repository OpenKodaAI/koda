import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';
import { Shimmer, fadeUp, useVariants } from '@/design-system/motion';
import type { Agent } from '@/domain';
import { AgentLink } from './AgentLink';

export interface ThinkingRowProps {
  agent: Agent;
}

/**
 * Before the first token: the agent's own mascot reading along in the avatar gutter (the typing
 * loader), its name, and a shimmering "Thinking…".
 */
export function ThinkingRow({ agent }: ThinkingRowProps) {
  const { t } = useTranslation('chat');
  const variants = useVariants(fadeUp);
  return (
    <motion.div
      variants={variants}
      initial="hidden"
      animate="visible"
      className="relative flex pt-2"
    >
      <div className="flex w-14 shrink-0 max-md:absolute">
        <AgentLink agentId={agent.id} name={agent.name} variant="avatar" className="-mt-0.5">
          <MascotLoader variant="typing" spec={agent.mascot} size="lg" />
        </AgentLink>
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1.5 max-md:gap-0">
        <AgentLink
          agentId={agent.id}
          name={agent.name}
          className="text-sm font-medium text-fg max-md:flex max-md:h-11 max-md:items-center max-md:pl-14"
        >
          {agent.name}
        </AgentLink>
        <span aria-hidden>
          <Shimmer className="text-base">{t('transcript.thinking')}</Shimmer>
        </span>
      </div>
      <span className="sr-only" role="status">
        {t('transcript.isThinking', { name: agent.name })}
      </span>
    </motion.div>
  );
}
