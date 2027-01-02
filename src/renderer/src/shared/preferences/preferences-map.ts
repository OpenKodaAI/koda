import { activityDetails } from './activity-detail';
import type { AppPreferences } from './preferences-store';
import { defined, pickValue, type SettingValues } from './values';

/** Preference fields stored under the same registry key (L26 §5.1). */
const SAME_NAME = [
  'theme',
  'translucentFrame',
  'density',
  'locale',
  'reduceMotion',
  'animateMascots',
  'usageDisplay',
  'statusBarDetail',
  'sendWith',
  'fontSize',
  'chatWidth',
  'activityDetail',
  'dateFormat',
  'timeFormat',
  'timezone',
] as const;

const NOTIFICATIONS = ['needsYou', 'finished', 'failed', 'mentions', 'sounds'] as const;

type Notifications = AppPreferences['notifications'];

/**
 * The store fields that changed in `values` (`settings.all`, flattened), compared with `current`.
 * Unknown or ill-typed values are ignored. `telemetry` has no registry key (L26 §5.6: no usage
 * data is collected), so it is never projected.
 */
export function preferencesFromSettings(
  values: SettingValues,
  current: AppPreferences,
): Partial<AppPreferences> {
  const { oneOf, bool, num, str } = pickValue;
  const read = defined<AppPreferences>({
    theme: oneOf(values['theme'], ['dark', 'light', 'system'] as const),
    translucentFrame: bool(values['translucentFrame']),
    density: oneOf(values['density'], ['compact', 'comfortable'] as const),
    locale: oneOf(values['locale'], ['en', 'pt-BR'] as const),
    reduceMotion: bool(values['reduceMotion']),
    animateMascots: bool(values['animateMascots']),
    usageDisplay: oneOf(values['usageDisplay'], ['used', 'remaining'] as const),
    statusBarDetail: oneOf(values['statusBarDetail'], ['compact', 'detailed'] as const),
    sendWith: oneOf(values['sendWith'], ['enter', 'mod-enter'] as const),
    fontSize: num(values['fontSize']),
    chatWidth: oneOf(values['chatWidth'], ['narrow', 'comfortable', 'wide'] as const),
    activityDetail: oneOf(values['activityDetail'], activityDetails),
    dateFormat: oneOf(values['dateFormat'], ['auto', 'dmy', 'mdy', 'ymd'] as const),
    timeFormat: oneOf(values['timeFormat'], ['12h', '24h'] as const),
    timezone: str(values['timezone']),
    notifications: undefined,
    telemetry: undefined,
  });
  const changed: Partial<AppPreferences> = {};
  for (const [field, value] of Object.entries(read)) {
    if (current[field as keyof AppPreferences] !== value)
      (changed as Record<string, unknown>)[field] = value;
  }
  const notifications: Notifications = { ...current.notifications };
  let notificationsChanged = false;
  for (const name of NOTIFICATIONS) {
    const value = bool(values[`notifications.${name}`]);
    if (value !== undefined && value !== notifications[name]) {
      notifications[name] = value;
      notificationsChanged = true;
    }
  }
  if (notificationsChanged) changed.notifications = notifications;
  return changed;
}

/**
 * The `settings.set` writes `patch` implies: one per changed registry key (`before` = null writes
 * every key `patch` names, e.g. to list them for a reset).
 */
export function preferencesToSettings(
  patch: Partial<AppPreferences>,
  before: AppPreferences | null,
): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const field of SAME_NAME) {
    const value = patch[field];
    if (value !== undefined && (before === null || before[field] !== value)) changes[field] = value;
  }
  if (patch.notifications) {
    for (const name of NOTIFICATIONS) {
      const value = patch.notifications[name];
      if (before === null || before.notifications[name] !== value)
        changes[`notifications.${name}`] = value;
    }
  }
  return changes;
}
