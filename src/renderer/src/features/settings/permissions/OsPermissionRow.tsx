import {
  AppWindow,
  Bell,
  FolderOpen,
  Mic,
  MousePointerClick,
  Power,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, type BadgeTone } from '@/design-system/primitives';
import type { OsPermission, OsPermissionOutcome, OsPermissionState } from '@/domain';
import { useCommand } from '@/services';
import { useReducedMotion } from '@/shared/preferences';
import { SettingRow } from '../components/SettingRow';
import { useNotificationPreview } from '../notifications/TestMenu';

export const permissionRows = {
  microphone: 'permissionMicrophone',
  screen: 'permissionScreen',
  accessibility: 'permissionAccessibility',
  notifications: 'permissionNotifications',
  files: 'permissionFiles',
  localNetwork: 'permissionLocalNetwork',
  loginItem: 'permissionLoginItem',
} as const satisfies Record<OsPermission, string>;

const ICONS: Record<OsPermission, LucideIcon> = {
  microphone: Mic,
  screen: AppWindow,
  accessibility: MousePointerClick,
  notifications: Bell,
  files: FolderOpen,
  localNetwork: Wifi,
  loginItem: Power,
};

const TONE: Record<OsPermissionState, BadgeTone> = {
  granted: 'success',
  denied: 'danger',
  'not-determined': 'neutral',
  restricted: 'danger',
  stale: 'warning',
  'needs-restart': 'warning',
  unknown: 'neutral',
  off: 'neutral',
};

/** The word on the one button. Without one there is nothing that a click could change. */
const ACTION: Partial<Record<OsPermissionState, 'allow' | 'repair' | 'restart' | 'check'>> = {
  denied: 'allow',
  'not-determined': 'allow',
  stale: 'repair',
  'needs-restart': 'restart',
  unknown: 'check',
};

type Said = Exclude<OsPermissionOutcome, 'granted'> | 'network';
/** True only until the person is back in Koda. */
const FOR_NOW: ReadonlySet<Said | undefined> = new Set<Said>(['asked', 'guided', 'opened']);

/** What a permission is for, what the system says about it, and one button that leads on. */
export function OsPermissionRow({ kind, state }: { kind: OsPermission; state: OsPermissionState }) {
  const { t } = useTranslation('settings');
  const request = useCommand('system.permissions.request');
  const preview = useNotificationPreview();
  const still = useReducedMotion();
  const [said, setSaid] = useState<Said>();
  useEffect(() => {
    if (!FOR_NOW.has(said)) return;
    const back = () => setSaid(undefined);
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [said]);
  const id = permissionRows[kind];
  const label = t(`rows.${id}.label`);
  // The system never says whether it shows notifications. One that comes up does.
  const test = kind === 'notifications' && state === 'unknown';
  const action = test ? 'test' : ACTION[state];

  const ask = async () => {
    if (test) return preview.send('finished');
    const answer = await request.run({ kind, still });
    if (!answer) return;
    const { outcome } = answer;
    if (outcome === 'granted') setSaid(undefined);
    else setSaid(outcome === 'asked' && kind === 'localNetwork' ? 'network' : outcome);
  };
  const hint = state === 'stale' || state === 'restricted' ? state : undefined;

  return (
    <SettingRow
      id={id}
      icon={ICONS[kind]}
      description={<p className="text-sm text-fg-muted">{t(`rows.${id}.description`)}</p>}
      below={
        <div role="status" className="-mt-2 text-sm text-fg-secondary empty:hidden">
          {hint ? <p>{t(`permissions.hint.${hint}`)}</p> : null}
          {said && state !== 'granted' ? <p>{t(`permissions.said.${said}`)}</p> : null}
          {request.state === 'error' ? <p>{t('permissions.said.unavailable')}</p> : null}
          {test ? preview.answer : null}
        </div>
      }
    >
      <Badge tone={TONE[state]} dot>
        {t(`permissions.state.${state}`)}
      </Badge>
      {action ? (
        <Button
          size="sm"
          aria-label={t('permissions.actionOf', {
            action: t(`permissions.action.${action}`),
            label,
          })}
          loading={request.state === 'pending' || preview.pending}
          onClick={() => void ask()}
        >
          {t(`permissions.action.${action}`)}
        </Button>
      ) : null}
    </SettingRow>
  );
}
