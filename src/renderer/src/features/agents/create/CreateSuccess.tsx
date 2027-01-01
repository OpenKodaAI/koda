import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Mascot, mascotPalette } from '@/design-system/mascots';
import { scaleIn, useVariants } from '@/design-system/motion';

export interface CreateSuccessProps {
  agent: Agent;
}

/** The "it's alive" moment: the new mascot hops in its success mood before the editor opens. */
export function CreateSuccess({ agent }: CreateSuccessProps) {
  const { t } = useTranslation('agents');
  const variants = useVariants(scaleIn);
  const palette = mascotPalette(agent.mascot.hue);
  return (
    <div
      className="absolute inset-0 z-20 flex animate-fade-in items-center justify-center bg-canvas/85 backdrop-blur-sm"
      role="status"
    >
      <motion.div
        variants={variants}
        initial="hidden"
        animate="visible"
        className="flex flex-col items-center gap-4 text-center"
      >
        <div
          className="flex size-56 items-center justify-center rounded-full"
          style={{ background: `radial-gradient(circle, ${palette.soft}, transparent 70%)` }}
        >
          <Mascot spec={agent.mascot} mood="success" size="hero" label={agent.name} />
        </div>
        <h2 className="text-2xl font-semibold tracking-tight">
          {t('create.success.title', { name: agent.name })}
        </h2>
        <p className="text-sm text-fg-muted">{t('create.success.hint')}</p>
      </motion.div>
    </div>
  );
}
