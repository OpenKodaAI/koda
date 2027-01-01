import { i18n } from '@/shared/i18n';

/**
 * Display text for an agent's role. Roles of the built-in agents are translated; anything a person
 * typed is shown as written.
 */
export function roleLabel(role: string): string {
  const key = role
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  if (!key || !i18n.isInitialized) return role;
  return i18n.t(`common:roles.${key}`, { defaultValue: role });
}
