import { Copy, Ellipsis, FlaskConical, Pencil, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
} from '@/design-system/primitives';
import {
  AuthorNote,
  AutomationSwitch,
  HostOwedNote,
  PausedNote,
  useAutomationCommands,
  useTriggerLabel,
} from '@/features/automations';
import type { CoreRoutine } from '@/services';
import { cn } from '@/shared/lib/cn';
import { TriggerIcon } from '../common/TriggerIcon';
import { formatFromNow } from '../lib/time';

export interface RoutineCardProps {
  routine: CoreRoutine;
  agentName: string;
  onEdit: () => void;
}

/** One routine: every control is a command of its own, not part of the agent's unsaved edits. */
export function RoutineCard({ routine, agentName, onEdit }: RoutineCardProps) {
  const { t, i18n } = useTranslation('agents');
  const triggerLabel = useTriggerLabel();
  const { runNow, test, duplicate, remove } = useAutomationCommands();
  const [starting, setStarting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { trigger, enabled, lastRunAt, nextRunAt } = routine;

  return (
    <article
      aria-label={routine.name}
      className="group -mx-3 flex flex-col gap-1.5 rounded-xl px-3 py-3 transition-colors duration-(--duration-fast) hover:bg-hover"
    >
      <header className="flex items-start gap-3">
        <TriggerIcon
          kind={trigger.kind}
          strokeWidth={1.75}
          className={cn('mt-0.5 size-4.5 shrink-0', enabled ? 'text-fg-muted' : 'text-fg-faint')}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className={cn('truncate text-base', enabled ? 'text-fg' : 'text-fg-secondary')}>
            {routine.name}
          </h3>
          <p className="text-sm text-fg-muted tabular sm:truncate">
            {[
              triggerLabel(routine),
              lastRunAt
                ? t('routines.lastRun', { when: formatFromNow(lastRunAt, i18n.language) })
                : t('routines.neverRan'),
              nextRunAt && enabled
                ? t('routines.nextRun', { when: formatFromNow(nextRunAt, i18n.language) })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            size="sm"
            label={t('routines.runNow')}
            title={t('routines.runNow')}
            disabled={starting}
            className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100"
            onClick={() => {
              setStarting(true);
              void runNow(routine).finally(() => setStarting(false));
            }}
          >
            <Play strokeWidth={1.75} />
          </IconButton>
          <Menu
            align="end"
            trigger={
              <IconButton size="sm" label={t('automations:row.menu', { name: routine.name })}>
                <Ellipsis strokeWidth={1.75} />
              </IconButton>
            }
          >
            <MenuItem icon={<Pencil strokeWidth={1.75} />} onSelect={onEdit}>
              {t('common:actions.edit')}
            </MenuItem>
            <MenuItem
              icon={<FlaskConical strokeWidth={1.75} />}
              onSelect={() => void test(routine)}
            >
              {t('automations:menu.test')}
            </MenuItem>
            <MenuItem icon={<Copy strokeWidth={1.75} />} onSelect={() => void duplicate(routine)}>
              {t('automations:menu.duplicate')}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              tone="danger"
              icon={<Trash2 strokeWidth={1.75} />}
              onSelect={() => setConfirming(true)}
            >
              {t('common:actions.delete')}
            </MenuItem>
          </Menu>
          <AutomationSwitch automation={routine} className="ml-1" />
        </div>
      </header>
      <PausedNote automation={routine} />
      {routine.author === 'agent' ? (
        <AuthorNote
          id={routine.id}
          name={routine.name}
          text={routine.instruction}
          trigger={trigger}
          agentName={agentName}
        />
      ) : null}
      <p className="line-clamp-2 pl-7.5 text-sm text-fg-muted">{routine.instruction}</p>
      <HostOwedNote install={routine.hostInstall} />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('automations:confirmDelete.title', { name: routine.name })}
        description={t('automations:confirmDelete.description')}
        confirmLabel={t('routines.delete')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={() => remove(routine).then(() => undefined)}
      />
    </article>
  );
}
