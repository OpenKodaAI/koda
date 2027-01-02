import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { MenuItem, MenuLabel } from '@/design-system/primitives';
import type { PermissionMode } from '@/domain';
import type { RuntimePolicy } from '@/features/providers';

type Mode = NonNullable<NonNullable<RuntimePolicy['view']>['mode']>;
type Cap = Mode['caps'][number];

/** Where the person changes what lowers the mode. The others have their answer in this menu. */
const PAGES: Partial<Record<Cap, string>> = {
  unsandboxed: '/settings/safety',
  review_pending: '/settings/safety',
  anchor_unconfirmed: '/settings/safety',
  vault_locked: '/settings/privacy',
};

/** The mode that holds now, when it is a lower one than the person chose (L09 §5.1). */
export function loweredMode(view: RuntimePolicy['view'], shown: PermissionMode): Mode | undefined {
  const mode = view?.mode;
  return mode?.chosen === shown && mode.effective !== shown ? mode : undefined;
}

export interface LoweredModeProps {
  mode: Mode;
  /** Chooses the mode of the chat again. Absent where that is not allowed. */
  onKeep?: (mode: PermissionMode) => void;
}

/** One line that says why the agent still asks, and the way to change that. */
export function LoweredMode({ mode, onKeep }: LoweredModeProps) {
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  // Each cap in the list lowers further than the one before it, so the last one decides.
  const cap = mode.caps.at(-1);
  const page = cap && PAGES[cap];
  return (
    <>
      <MenuLabel className="text-xs text-warning">
        {t(`composer.lowered.${cap ?? 'other'}`, {
          mode: t(`common:permission.${mode.effective}`),
          defaultValue: t('composer.lowered.other', {
            mode: t(`common:permission.${mode.effective}`),
          }),
        })}
      </MenuLabel>
      {cap === 'agent_verified' && onKeep ? (
        <MenuItem onSelect={() => onKeep(mode.chosen)}>
          {t('composer.useHere', { mode: t(`common:permission.${mode.chosen}`) })}
        </MenuItem>
      ) : null}
      {page ? (
        <MenuItem onSelect={() => void navigate(page)}>{t('composer.openSettings')}</MenuItem>
      ) : null}
    </>
  );
}
