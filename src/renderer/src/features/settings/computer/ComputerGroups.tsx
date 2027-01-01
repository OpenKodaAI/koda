import { useQuery } from '@/services';
import { ComingSoon } from '@/design-system/primitives';
import { LocalOnly } from '../components/LocalOnly';
import { QueryNotice } from '../components/QueryNotice';
import { useSettingValues } from '../lib/use-setting-values';
import { BrowserGroup } from './BrowserGroup';
import { BrowserProfilesGroup } from './BrowserProfilesGroup';
import { ScreenGroup } from './ScreenGroup';
import { SignInsGroup } from './SignInsGroup';

/**
 * Settings → Computer use (L23 §9): the browser of the agents, the control of this
 * computer with what the system allows, the browser profiles and the sign-ins that agents fill in.
 * All of it changes at this computer only (L26 §7).
 */
export function ComputerGroups() {
  const settings = useSettingValues();
  const status = useQuery('computer.status', {});
  if (status.status === 'unavailable') return <ComingSoon />;
  if (settings.query.status !== 'ready' || !settings.values)
    return <QueryNotice query={settings.query} />;
  if (!status.data) return <QueryNotice query={status} />;
  return (
    <LocalOnly>
      <BrowserGroup settings={settings} status={status.data.browser} />
      <ScreenGroup settings={settings} status={status.data.desktop} />
      <BrowserProfilesGroup live={status.data.live} />
      <SignInsGroup />
    </LocalOnly>
  );
}
