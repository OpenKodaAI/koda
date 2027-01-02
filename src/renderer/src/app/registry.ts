import { agentsFeature } from '@/features/agents';
import { automationsFeature } from '@/features/automations';
import { chatFeature } from '@/features/chat';
import { codeFeature } from '@/features/code';
import { computerFeature } from '@/features/computer';
import { galleryFeature } from '@/features/gallery';
import { homeFeature } from '@/features/home';
import { hostsFeature } from '@/features/hosts';
import { inboxFeature } from '@/features/inbox';
import { integrationsFeature } from '@/features/integrations';
import { onboardingFeature } from '@/features/onboarding';
import { providersFeature } from '@/features/providers';
import { remoteFeature } from '@/features/remote';
import { reportsFeature } from '@/features/reports';
import { searchFeature } from '@/features/search';
import { settingsFeature } from '@/features/settings';
import { sidebarFeature } from '@/features/sidebar';
import { statusbarFeature } from '@/features/statusbar';
import { tasksFeature } from '@/features/tasks';
import { updatesFeature } from '@/features/updates';
import { voiceFeature } from '@/features/voice';
import type { Command, FeatureManifest } from '@/shared/feature';
import type { LocaleBundle } from '@/shared/i18n';

/** Every feature in the app. Adding a feature means adding one line here. */
export const features: FeatureManifest[] = [
  homeFeature,
  chatFeature,
  inboxFeature,
  agentsFeature,
  tasksFeature,
  automationsFeature,
  integrationsFeature,
  providersFeature,
  codeFeature,
  reportsFeature,
  settingsFeature,
  onboardingFeature,
  galleryFeature,
  sidebarFeature,
  statusbarFeature,
  searchFeature,
  computerFeature,
  hostsFeature,
  remoteFeature,
  updatesFeature,
  voiceFeature,
];

export const shellRoutes = features.flatMap((feature) => feature.routes ?? []);
export const fullscreenRoutes = features.flatMap((feature) => feature.fullscreenRoutes ?? []);

export const localeBundles: Record<string, LocaleBundle> = Object.fromEntries(
  features.map((feature) => [feature.id, feature.locales]),
);

/** Commands contributed by features, tagged with the namespace their title lives in. */
export const commands: (Command & { namespace: string })[] = features.flatMap((feature) =>
  (feature.commands ?? []).map((command) => ({ ...command, namespace: feature.id })),
);
