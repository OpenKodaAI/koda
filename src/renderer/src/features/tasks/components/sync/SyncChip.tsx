import { CircleAlert, CircleCheck, CircleDashed, Hand, Unplug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TaskExternal } from '@/domain';
import { cn } from '@/shared/lib/cn';

const looks = {
  synced: { Icon: CircleCheck, tone: 'text-success' },
  pending: { Icon: CircleDashed, tone: 'text-fg-muted' },
  held: { Icon: Hand, tone: 'text-warning' },
  conflict: { Icon: CircleAlert, tone: 'text-danger' },
  disconnected: { Icon: Unplug, tone: 'text-fg-muted' },
} as const;

/** Whether Koda and the other tracker agree (L17 §9). */
export function SyncChip({ external, source }: { external: TaskExternal; source: string }) {
  const { t } = useTranslation('tasks');
  const { Icon, tone } = looks[external.sync];
  // An issue that was only imported once is not kept in step, so it is not "in sync" either.
  const state = external.linkId || external.sync !== 'synced' ? external.sync : 'imported';
  return (
    <span className="inline-flex items-center gap-1 text-xs text-fg-secondary">
      <Icon
        strokeWidth={1.75}
        className={cn('size-3.5 shrink-0', state === 'imported' ? 'text-fg-muted' : tone)}
        aria-hidden
      />
      {t(`sync.state.${state}`, { source })}
    </span>
  );
}
