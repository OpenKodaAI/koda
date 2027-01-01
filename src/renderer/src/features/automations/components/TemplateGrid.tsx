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
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg-muted">{t('templates.hint')}</p>
      <motion.ul
        variants={parent}
        initial="hidden"
        animate="visible"
        className="grid grid-cols-2 gap-2"
      >
        {templateIds.map((id) => {
          const Icon = icons[id];
          return (
            <motion.li key={id} variants={item}>
              <button
                type="button"
                onClick={() => onPick(id)}
                className="flex h-full w-full items-start gap-3 rounded-lg border border-line bg-surface p-3 text-left transition-colors duration-(--duration-fast) outline-none hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-secondary">
                  <Icon strokeWidth={1.75} className="size-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium text-fg">{t(`templates.${id}.name`)}</span>
                  <span className="text-xs text-fg-muted">{t(`templates.${id}.description`)}</span>
                </span>
              </button>
            </motion.li>
          );
        })}
      </motion.ul>
    </div>
  );
}
