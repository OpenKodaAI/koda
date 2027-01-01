import { ArrowRightLeft, Copy, ExternalLink, Ellipsis, Signal, CircleX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Task } from '@/domain';
import {
  IconButton,
  Kbd,
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  toast,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { priorities } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { categories, defaultState, orderedStates, stateOf, statesIn } from '../lib/workflow';
import { editTask, moveTask } from '../store/task-commands';
import { useStates } from '../store/use-team-workflow';
import { PriorityIcon } from './PriorityIcon';
import { StateGlyph } from './StateGlyph';

export interface TaskCardMenuProps {
  task: Task;
  /** Adds an "Open" item (cards); the drawer leaves it out. */
  onOpen?: () => void;
  className?: string;
}

const icon = { strokeWidth: 1.75 } as const;

/** Card `⋯` menu — also the keyboard alternative to drag and drop ("Move to ▸"). */
export function TaskCardMenu({ task, onOpen, className }: TaskCardMenuProps) {
  const { t } = useTranslation('tasks');
  const nameOf = useStateName();
  const states = orderedStates(useStates());
  const current = stateOf(task, states);

  const copyLink = () => {
    void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/tasks/${task.id}`);
    toast({ title: t('toast.linkCopied', { key: task.key }), tone: 'success' });
  };

  return (
    <Menu
      align="end"
      trigger={
        <IconButton
          label={t('card.menu', { key: task.key })}
          size="sm"
          data-no-drag
          className={cn('relative z-10', className)}
        >
          <Ellipsis {...icon} />
        </IconButton>
      }
    >
      {onOpen ? (
        <MenuItem icon={<ExternalLink {...icon} />} onSelect={onOpen}>
          {t('common:actions.open')}
        </MenuItem>
      ) : null}
      <MenuSub label={t('card.moveTo')} icon={<ArrowRightLeft {...icon} />}>
        <MenuRadioGroup
          value={current.id}
          onValueChange={(stateId) => void moveTask(task.id, stateId, null)}
        >
          {categories.map((category) => {
            const group = statesIn(states, category);
            if (group.length === 0) return null;
            return (
              <div key={category} role="presentation">
                {states[0]?.category === category ? null : <MenuSeparator />}
                {group.map((state) => (
                  <MenuRadioItem
                    key={state.id}
                    value={state.id}
                    icon={<StateGlyph state={state} />}
                  >
                    {nameOf(state)}
                  </MenuRadioItem>
                ))}
              </div>
            );
          })}
        </MenuRadioGroup>
        {onOpen ? (
          <>
            <MenuSeparator />
            <MenuLabel className="flex items-center gap-1.5 font-normal">
              <Kbd keys={['alt', 'left']} />
              <Kbd keys={['alt', 'right']} />
              {t('card.moveHint')}
            </MenuLabel>
          </>
        ) : null}
      </MenuSub>
      <MenuSub label={t('fields.priority')} icon={<Signal {...icon} />}>
        <MenuRadioGroup
          value={task.priority}
          onValueChange={(priority) =>
            void editTask(task.id, { priority: priority as Task['priority'] })
          }
        >
          {priorities.map((priority) => (
            <MenuRadioItem
              key={priority}
              value={priority}
              icon={<PriorityIcon priority={priority} />}
            >
              {t(`priority.${priority}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSub>
      <MenuItem icon={<Copy {...icon} />} onSelect={copyLink}>
        {t('actions.copyLink')}
      </MenuItem>
      {current.category !== 'cancelled' ? (
        <>
          <MenuSeparator />
          <MenuItem
            tone="danger"
            icon={<CircleX {...icon} />}
            onSelect={() => void moveTask(task.id, defaultState(states, 'cancelled').id, null)}
          >
            {t('actions.cancelTask')}
          </MenuItem>
        </>
      ) : null}
    </Menu>
  );
}
