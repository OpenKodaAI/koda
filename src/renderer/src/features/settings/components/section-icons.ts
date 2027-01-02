import {
  Bell,
  FlaskConical,
  Info,
  Keyboard,
  Languages,
  LockKeyhole,
  Mic,
  Palette,
  Settings2,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { conceptIcons } from '@/design-system/icons';
import type { SettingsSectionId } from '../lib/settings-index';

/** A section about something the app has a sign for takes that sign. */
export const sectionIcons: Record<SettingsSectionId, LucideIcon> = {
  general: Settings2,
  appearance: Palette,
  language: Languages,
  notifications: Bell,
  shortcuts: Keyboard,
  profile: UserRound,
  agents: conceptIcons.agent,
  safety: conceptIcons.permission,
  permissions: conceptIcons.permission,
  computer: conceptIcons.computer,
  memory: conceptIcons.memory,
  tasks: conceptIcons.task,
  automations: conceptIcons.automation,
  providers: conceptIcons.provider,
  voice: Mic,
  labs: FlaskConical,
  integrations: conceptIcons.integration,
  git: conceptIcons.branch,
  hosts: conceptIcons.host,
  remote: conceptIcons.remote,
  privacy: LockKeyhole,
  about: Info,
};
