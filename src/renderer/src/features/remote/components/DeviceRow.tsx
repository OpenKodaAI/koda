import { Laptop, MoreHorizontal, Smartphone, type LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import {
  Badge,
  IconButton,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  Timestamp,
  toast,
} from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { useCommand, type DeviceView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

const ICONS: Record<DeviceView['platform'], LucideIcon> = {
  ios: Smartphone,
  android: Smartphone,
  macos: Laptop,
  windows: Laptop,
  linux: Laptop,
  other: Smartphone,
};

export type DeviceAction = 'rename' | 'access' | 'renew' | 'revoke' | 'register' | 'clear';
export interface DeviceRowProps {
  device: DeviceView;
  /** Whether the address of now can carry a biometric confirmation. */
  biometrics: boolean;
  onAction: (action: DeviceAction, device: DeviceView) => void;
}

/** One paired device: what it may do, when it was here, and until when it can come back. */
export function DeviceRow({ device, biometrics, onAction }: DeviceRowProps) {
  const { t } = useTranslation('remote');
  const dates = useDates();
  const id = useId();
  const update = useCommand('remote.devices.update');
  const push = useCommand('remote.push.test');
  const hostName = useHostName();
  const Icon = ICONS[device.platform];
  const live = device.state === 'active';
  const deviceId = device.id as `dev_${string}`;
  const error = update.error ?? push.error;
  const testPush = async () => {
    const result = await push.run({ deviceId });
    if (result)
      toast({
        tone: result.delivered ? 'success' : 'warning',
        title: t(result.delivered ? 'push.sent' : 'push.notSent', { name: device.name }),
      });
  };
  return (
    <li data-device={device.id} aria-labelledby={id} className="flex flex-col gap-1.5 py-3">
      <div className="flex items-start gap-3">
        <Icon aria-hidden strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-fg-muted" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg">
            <span id={id} className="wrap-anywhere">
              {device.name}
            </span>
            {live ? null : (
              <Badge tone={device.state === 'revoked' ? 'neutral' : 'warning'}>
                {t(`devices.${device.state}`)}
              </Badge>
            )}
            {device.current ? <Badge>{t('devices.current')}</Badge> : null}
            {device.webauthnRegistered ? (
              <Badge tone={device.confirmOnDevice ? 'success' : 'neutral'}>
                {t(device.confirmOnDevice ? 'devices.confirms' : 'devices.registered')}
              </Badge>
            ) : null}
          </p>
          <p className="text-xs text-fg-muted">
            {t(`platform.${device.platform}`)} ·{' '}
            {device.scopes.map((scope) => t(`scopes.${scope}`)).join(', ')}
          </p>
          <p className="text-xs text-fg-muted">
            {device.lastSeenAt ? (
              <>
                {t('devices.lastSeen')} <Timestamp date={device.lastSeenAt} />
                {device.lastSource ? ` · ${device.lastSource}` : null}
              </>
            ) : (
              t('devices.neverSeen')
            )}
            {live ? (
              <>
                {' '}
                ·{' '}
                {device.expiresAt === null
                  ? t('devices.noEnd')
                  : t('devices.until', { date: dates.date(device.expiresAt) })}
              </>
            ) : null}
          </p>
          {device.hostId ? (
            <p className="text-xs text-fg-muted">
              {t('devices.ofHost', { name: hostName(device.hostId) })}
            </p>
          ) : null}
          {device.stranded && device.state !== 'revoked' ? (
            <p className="text-xs text-warning">{t('devices.stranded')}</p>
          ) : null}
        </div>
        {device.state === 'revoked' ? null : (
          <Menu
            align="end"
            trigger={
              <IconButton size="sm" label={t('devices.menuOf', { name: device.name })}>
                <MoreHorizontal strokeWidth={1.75} />
              </IconButton>
            }
          >
            <MenuItem onSelect={() => onAction('rename', device)}>{t('devices.rename')}</MenuItem>
            <MenuItem onSelect={() => onAction('access', device)}>{t('devices.access')}</MenuItem>
            <MenuItem onSelect={() => onAction('renew', device)}>{t('devices.renew')}</MenuItem>
            {/* A host knows no biometrics and sends no notification. */}
            {device.hostId ? null : (
              <>
                <MenuSeparator />
                {device.webauthnRegistered ? (
                  <>
                    <MenuCheckboxItem
                      checked={device.confirmOnDevice}
                      onCheckedChange={(on) =>
                        void update.run({ id: deviceId, confirmOnDevice: on === true })
                      }
                    >
                      {t('devices.confirmOnDevice')}
                    </MenuCheckboxItem>
                    <MenuItem onSelect={() => onAction('clear', device)}>
                      {t('devices.clear')}
                    </MenuItem>
                  </>
                ) : (
                  <MenuItem disabled={!biometrics} onSelect={() => onAction('register', device)}>
                    {t('devices.register')}
                  </MenuItem>
                )}
                <MenuItem disabled={!device.notifications} onSelect={() => void testPush()}>
                  {t('push.test')}
                </MenuItem>
              </>
            )}
            <MenuSeparator />
            <MenuItem tone="danger" onSelect={() => onAction('revoke', device)}>
              {t('devices.revoke')}
            </MenuItem>
          </Menu>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(error.messageRef)}
        </p>
      ) : null}
    </li>
  );
}
