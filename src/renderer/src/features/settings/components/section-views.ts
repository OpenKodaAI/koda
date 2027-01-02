import type { ComponentType } from 'react';
import { ComputerGroups } from '../computer/ComputerGroups';
import type { SettingsSectionId } from '../lib/settings-index';
import { PermissionsSection } from '../permissions/PermissionsSection';
import { AboutSection } from '../sections/AboutSection';
import { AgentsSection } from '../sections/AgentsSection';
import { AppearanceSection } from '../sections/AppearanceSection';
import { AutomationsSection } from '../sections/AutomationsSection';
import { GeneralSection } from '../sections/GeneralSection';
import { GitSection } from '../sections/GitSection';
import { HostsSection } from '../sections/HostsSection';
import { IntegrationsSection } from '../sections/IntegrationsSection';
import { LabsSection } from '../sections/LabsSection';
import { LanguageSection } from '../sections/LanguageSection';
import { MemorySection } from '../sections/MemorySection';
import { NotificationsSection } from '../sections/NotificationsSection';
import { ProfileSection } from '../sections/ProfileSection';
import { PrivacySection } from '../sections/PrivacySection';
import { ProvidersSection } from '../sections/ProvidersSection';
import { RemoteSection } from '../sections/RemoteSection';
import { SafetySection } from '../sections/SafetySection';
import { TaskSourcesGroup } from '../task-sources/TaskSourcesGroup';
import { VoiceSection } from '../voice/VoiceSection';
import { ShortcutsSection } from '../sections/ShortcutsSection';

export const sectionViews: Record<SettingsSectionId, ComponentType> = {
  profile: ProfileSection,
  general: GeneralSection,
  permissions: PermissionsSection,
  computer: ComputerGroups,
  appearance: AppearanceSection,
  language: LanguageSection,
  notifications: NotificationsSection,
  shortcuts: ShortcutsSection,
  providers: ProvidersSection,
  integrations: IntegrationsSection,
  agents: AgentsSection,
  tasks: TaskSourcesGroup,
  automations: AutomationsSection,
  memory: MemorySection,
  safety: SafetySection,
  remote: RemoteSection,
  hosts: HostsSection,
  git: GitSection,
  voice: VoiceSection,
  labs: LabsSection,
  privacy: PrivacySection,
  about: AboutSection,
};
