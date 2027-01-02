import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useDataLayer, useQuery } from '@/services';
import { PermissionRow } from '../computer/PermissionRow';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { useSettingsSearch } from '../lib/search-context';
import { OsPermissionRow, permissionRows } from './OsPermissionRow';

const ON_SCREEN = ['screen', 'accessibility'] as const;

/**
 * Settings → This computer (`docs/spec/16-permissions.md` §2): everything that the system of this
 * computer has to allow for a feature of Koda, in one place. On a Wayland desktop that is what its
 * portal says (L23 §5.4). Where a system asks for nothing there is no group.
 */
export function PermissionsSection() {
  // A phone has its own permissions, and those of the computer are not its business.
  return useDataLayer().target === 'pwa' ? null : <Permissions />;
}

function Permissions() {
  const { t } = useTranslation('settings');
  const searching = useSettingsSearch().matches !== null;
  const list = useQuery('system.permissions.list', {});
  const computer = useQuery('computer.status', {});
  const { refetch } = list;
  // The person comes back from the settings of the system, which tell nobody what changed.
  useEffect(() => {
    const look = () => void refetch();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [refetch]);

  if (list.status === 'unavailable') return null;
  if (!list.data) return <QueryNotice query={list} />;
  const { items } = list.data;
  const desktop = computer.data?.desktop;
  const portal =
    desktop &&
    desktop.platformSupport !== 'unavailable' &&
    !items.some(({ kind }) => kind === 'screen')
      ? ON_SCREEN.filter((kind) => desktop.permissions[kind] !== 'unsupported')
      : [];
  if (items.length + portal.length === 0) return null;
  const mac = items.some(({ kind }) => kind === 'accessibility');
  return (
    <SettingGroup id="systemPermissions" description={t('permissions.about')}>
      {items.map((item) => (
        <OsPermissionRow key={item.kind} {...item} />
      ))}
      {desktop &&
        portal.map((kind) => (
          <PermissionRow key={kind} id={permissionRows[kind]} state={desktop.permissions[kind]} />
        ))}
      {mac && !searching ? (
        <p className="pt-2 text-sm text-fg-muted">{t('permissions.notNeeded')}</p>
      ) : null}
    </SettingGroup>
  );
}
