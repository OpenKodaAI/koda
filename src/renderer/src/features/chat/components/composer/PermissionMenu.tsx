import { ChevronDown, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { permissionModeIcons } from '@/design-system/icons';
import {
  Button,
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
} from '@/design-system/primitives';
import type { PermissionMode } from '@/domain';
import { usePermissionGate, type RuntimeTarget } from '@/features/providers';
import { useChatTarget } from '../use-chat-target';
import { cn } from '@/shared/lib/cn';
import { LoweredMode, loweredMode } from './LoweredMode';
import { useChatMode } from './use-chat-mode';

const modes: PermissionMode[] = ['ask', 'auto-edit', 'full-access', 'plan'];

export interface PermissionMenuProps {
  /** The mode that the chat was opened with. */
  value: PermissionMode;
  switching?: boolean;
  /** Resolves when the choice is stored. */
  onChange: (mode: PermissionMode) => Promise<void>;
}

/** What the agent may do without asking. The default (ask) shows only its icon; full access is amber. */
export function PermissionMenu(props: PermissionMenuProps) {
  const target = useChatTarget();
  const { t } = useTranslation('chat');
  if (!target)
    return (
      <Button disabled variant="ghost" size="md" aria-label={t('providers:policy.unavailable')}>
        {t('common:permission.' + props.value)}
      </Button>
    );
  return <TargetMenu {...props} target={target} />;
}
function TargetMenu({
  value: loaded,
  onChange,
  target,
  switching,
}: PermissionMenuProps & { target: RuntimeTarget }) {
  const { mode: value, choose } = useChatMode(target, loaded, onChange);
  const gate = usePermissionGate(target, value, (mode) => void choose(mode), switching);
  const { t } = useTranslation('chat');
  const Icon = permissionModeIcons[value];
  const lowered = loweredMode(gate.policy.view, value);
  const full = value === 'full-access' && !lowered;
  const name = t(`common:permission.${value}`);
  return (
    <>
      {gate.dialog}
      <Menu
        side="top"
        trigger={
          <Button
            disabled={switching}
            variant="ghost"
            size="md"
            aria-label={
              lowered
                ? t('composer.permissionLowered', {
                    mode: name,
                    effective: t(`common:permission.${lowered.effective}`),
                  })
                : t('composer.permission', { mode: name })
            }
            className={cn('shrink-0 px-2', full && 'text-warning hover:text-warning')}
            icon={<Icon strokeWidth={1.75} className="size-4" />}
            iconRight={
              lowered ? (
                <TriangleAlert strokeWidth={1.75} className="size-3.5 text-warning" />
              ) : value === 'ask' ? undefined : (
                <ChevronDown strokeWidth={1.75} className="hidden size-3 opacity-60 @sm:block" />
              )
            }
          >
            {value === 'ask' ? null : (
              // The mode name drops out on a narrow composer; the icon and the label stay.
              <span className="hidden @lg:inline">{name}</span>
            )}
          </Button>
        }
        contentClassName="w-72"
      >
        {lowered && (
          <LoweredMode mode={lowered} {...(gate.reason(value) ? {} : { onKeep: gate.choose })} />
        )}
        <MenuLabel>{t('composer.permissionTitle')}</MenuLabel>
        <MenuRadioGroup value={value} onValueChange={(next) => gate.choose(next as PermissionMode)}>
          {modes.map((mode) => {
            const ModeIcon = permissionModeIcons[mode];
            return (
              <MenuRadioItem
                key={mode}
                value={mode}
                disabled={!!gate.reason(mode)}
                icon={<ModeIcon />}
                description={gate.reason(mode) ?? t(`composer.permissionHint.${mode}`)}
                className={mode === 'full-access' ? 'text-warning' : undefined}
              >
                {t(`common:permission.${mode}`)}
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
        {gate.needsReview && (
          <MenuItem onSelect={() => gate.choose('full-access')}>
            {t('providers:policy.title')}
          </MenuItem>
        )}
      </Menu>
    </>
  );
}
