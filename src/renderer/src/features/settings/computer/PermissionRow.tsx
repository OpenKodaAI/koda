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
/** States that can be another one by now. */
const OPEN: ReadonlySet<State> = new Set<State>(['stale', 'denied', 'not-determined']);

/**
 * What the portal of a Wayland desktop says about the screen and the input (L23 §5.4). It has no page
 * in the settings of the system, so there is only a way to ask it again.
 */
export function PermissionRow({ id, state }: { id: string; state: State }) {
  const { t } = useTranslation('settings');
  const check = useCommand('computer.permissions.check');
  const label = t(`rows.${id}.label`);
  return (
    <SettingRow
      id={id}
      description={<p className="text-sm text-fg-muted">{t(`rows.${id}.description`)}</p>}
      below={
        state === 'stale' || state === 'restricted' ? (
          <p role="status" className="-mt-2 text-sm text-fg-secondary">
            {t(`computer.permission.hint.${state}`)}
          </p>
        ) : null
      }
    >
      <Badge tone={TONE[state]} dot>
        {t(`computer.permission.state.${state}`)}
      </Badge>
      {OPEN.has(state) ? (
        <Button
          size="sm"
          aria-label={t('computer.permission.checkOf', { label })}
          loading={check.state === 'pending'}
          onClick={() => void check.run({})}
        >
          {t('computer.permission.check')}
        </Button>
      ) : null}
    </SettingRow>
  );
}
