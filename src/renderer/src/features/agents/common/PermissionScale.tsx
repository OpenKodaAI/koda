import { TriangleAlert } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { PermissionMode } from '@/domain';
import { permissionModeIcons } from '@/design-system/icons';
import { cn } from '@/shared/lib/cn';
import { permissionModes } from '../lib/permissions';

export interface PermissionScaleProps {
  value: PermissionMode;
  onValueChange: (mode: PermissionMode) => void;
  /** Why a mode is not on offer; nothing when it is. */
  reasonOf: (mode: PermissionMode) => string | undefined;
}

/**
 * How far the agent goes without asking, as one track of four stops: only looks → works alone.
 * What the chosen stop means stands under it, and the risk of the last one stays in sight.
 */
export function PermissionScale({ value, onValueChange, reasonOf }: PermissionScaleProps) {
  const { t } = useTranslation('agents');
  const at = permissionModes.indexOf(value);
  const risky = value === 'full-access';
  const reasons = new Map<string, PermissionMode[]>();
  for (const mode of permissionModes) {
    const reason = reasonOf(mode);
    if (reason) reasons.set(reason, [...(reasons.get(reason) ?? []), mode]);
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
      <RadioGroup.Root
        value={value}
        onValueChange={(mode) => onValueChange(mode as PermissionMode)}
        orientation="horizontal"
        aria-label={t('permissions.mode')}
        className="relative grid grid-cols-4"
      >
        {/* From the middle of the first stop to the middle of the last one. */}
        <span aria-hidden className="absolute top-5 right-[12.5%] left-[12.5%] h-0.5 bg-line">
          <span
            className={cn(
              'block h-full transition-[width] duration-(--duration-slow) ease-out',
              risky ? 'bg-warning' : 'bg-fg-secondary',
            )}
            style={{ width: `${(at / (permissionModes.length - 1)) * 100}%` }}
          />
        </span>
        {permissionModes.map((mode, index) => {
          const Icon = permissionModeIcons[mode];
          const chosen = mode === value;
          return (
            <RadioGroup.Item
              key={mode}
              value={mode}
              disabled={!!reasonOf(mode)}
              className="group relative flex min-w-0 flex-col items-center gap-2 rounded-lg px-1 text-center outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:opacity-50"
            >
              {/* The tints are see-through: this keeps the track behind the stop. */}
              <span className="rounded-full bg-surface">
                <span
                  className={cn(
                    'flex size-10 items-center justify-center rounded-full border transition-colors duration-(--duration-fast)',
                    chosen
                      ? risky
                        ? 'border-warning bg-warning-soft text-warning'
                        : 'border-accent bg-accent text-accent-fg'
                      : cn(
                          'text-fg-muted group-enabled:group-hover:border-ring group-enabled:group-hover:text-fg',
                          index < at ? 'border-fg-secondary' : 'border-line-strong',
                        ),
                  )}
                >
                  <Icon aria-hidden strokeWidth={1.75} className="size-4.5" />
                </span>
              </span>
              <span
                className={cn(
                  'text-xs text-balance',
                  chosen ? 'font-medium text-fg' : 'text-fg-muted',
                )}
              >
                {t(`permissions.modes.${mode}.label`)}
              </span>
            </RadioGroup.Item>
          );
        })}
      </RadioGroup.Root>
      <p
        className={cn(
          'flex items-start justify-center gap-2 text-sm',
          risky
            ? 'rounded-md bg-warning-soft px-3 py-2.5 text-fg'
            : 'text-center text-fg-secondary',
        )}
      >
        {risky ? (
          <TriangleAlert
            aria-hidden
            strokeWidth={1.75}
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
        ) : null}
        {risky ? t('permissions.fullAccessWarning') : t(`permissions.modes.${value}.description`)}
      </p>
      {[...reasons].map(([reason, modes]) => (
        <p key={reason} className="text-center text-xs text-fg-secondary">
          {/* A reason that stops every mode names none of them. */}
          {modes.length < permissionModes.length ? (
            <span className="font-medium">
              {modes.map((mode) => t(`permissions.modes.${mode}.label`)).join(', ')}:{' '}
            </span>
          ) : null}
          {reason}
        </p>
      ))}
    </div>
  );
}
