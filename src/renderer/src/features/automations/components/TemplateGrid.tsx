import { ChartColumn, Bug, FilePlus2, Package, Sun, Wrench } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { templateIds, type TemplateId } from '../lib/templates';

export interface TemplateGridProps {
  onPick: (id: TemplateId) => void;
}

const icons: Record<TemplateId, typeof Sun> = {
  digest: Sun,
  triage: Bug,
  report: ChartColumn,
  ci: Wrench,
  deps: Package,
  blank: FilePlus2,
};

/** Template cards shown first in the "New automation" dialog. */
export function TemplateGrid({ onPick }: TemplateGridProps) {
  const { t } = useTranslation('automations');
  const parent = useVariants(stagger());
  const item = useVariants(listItem);
  return (
    <motion.ul
      variants={parent}
      initial="hidden"
      animate="visible"
      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      {templateIds.map((id) => {
        const Icon = icons[id];
        return (
          <motion.li key={id} variants={item}>
            <button
              type="button"
              onClick={() => onPick(id)}
              className="group flex h-full w-full items-center gap-3.5 rounded-2xl bg-control p-3.5 text-left transition-colors duration-(--duration-fast) hover:bg-control-hover"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-hover text-fg-muted transition-colors duration-(--duration-fast) group-hover:text-fg">
                <Icon strokeWidth={1.75} className="size-4.5" />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-base text-fg">{t(`templates.${id}.name`)}</span>
                <span className="text-sm text-fg-muted">{t(`templates.${id}.description`)}</span>
              </span>
            </button>
          </motion.li>
        );
      })}
    </motion.ul>
  );
}
