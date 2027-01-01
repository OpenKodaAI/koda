import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, type BadgeTone } from '@/design-system/primitives';
import { useCommand, type ComputerStatus } from '@/services';
import { SettingRow } from '../components/SettingRow';

type Permissions = ComputerStatus['desktop']['permissions'];
type State = Permissions[keyof Permissions];

const TONE: Record<State, BadgeTone> = {
  granted: 'success',
  stale: 'warning',
  denied: 'danger',
  'not-determined': 'warning',
  restricted: 'danger',
  unsupported: 'neutral',
};
/** States that the person can change in the settings of the system. */
const OPEN: ReadonlySet<State> = new Set<State>(['stale', 'denied', 'not-determined']);

/** One permission of the system: its state as the Core reads it, and the way to change it. */
export function PermissionRow({
  id,
  kind,
  state,
  unavailable,
  noSettings = false,
}: {
  id: string;
  kind: keyof Permissions;
  state: State;
  /** Koda cannot control this computer at all, so no permission helps. */
  unavailable: boolean;
  /** The system has no page for this permission. */
  noSettings?: boolean;
}) {
  const { t } = useTranslation('settings');
  const request = useCommand('computer.permissions.request');
  const check = useCommand('computer.permissions.check');
  const [relaunch, setRelaunch] = useState(false);
  const open = OPEN.has(state);
  const label = t(`rows.${id}.label`);
  const hint =
    state === 'stale' || state === 'restricted' ? t(`computer.permission.hint.${state}`) : null;

  const ask = async () => {
    const answer = await request.run({ kind });
    if (answer?.relaunchRequired) setRelaunch(true);
  };

  return (
    <SettingRow
      id={id}
      below={
        open || hint ? (
          <div className="flex flex-col items-start gap-2">
            {hint || relaunch ? (
              <p role="status" className="text-xs text-fg-secondary">
                {hint} {relaunch ? t('computer.permission.relaunch') : null}
              </p>
            ) : null}
            {open ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('computer.permission.checkOf', { label })}
                  loading={check.state === 'pending'}
                  onClick={() => void check.run({})}
                >
                  {t('computer.permission.check')}
                </Button>
                {noSettings ? null : (
                  <Button
                    size="sm"
                    aria-label={t('computer.permission.openOf', { label })}
                    loading={request.state === 'pending'}
                    onClick={() => void ask()}
                  >
                    {t('computer.permission.open')}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        ) : null
      }
    >
      <Badge tone={TONE[state]} dot>
        {t(
          unavailable && state === 'unsupported'
            ? 'computer.permission.unavailable'
            : `computer.permission.state.${state}`,
        )}
      </Badge>
    </SettingRow>
  );
}
