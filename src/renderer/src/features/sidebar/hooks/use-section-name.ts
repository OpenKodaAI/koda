import { useTranslation } from 'react-i18next';
import type { SidebarSection } from '@/domain';

/** English names the workspace gives built-in sections; a different name was chosen by the user. */
const builtInNames: Record<Exclude<SidebarSection['kind'], 'custom'>, string> = {
  agents: 'Agents',
  channels: 'Channels',
  projects: 'Projects',
};

/**
 * The name to show for a section: built-in sections (agents, channels, projects) are translated
 * unless renamed; user sections keep the name they were given.
 */
export function sectionName(
  section: Pick<SidebarSection, 'kind' | 'name'>,
  translate: (kind: keyof typeof builtInNames) => string,
): string {
  if (section.kind === 'custom' || section.name !== builtInNames[section.kind]) return section.name;
  return translate(section.kind);
}

export function useSectionName(section: Pick<SidebarSection, 'kind' | 'name'>): string {
  const { t } = useTranslation('sidebar');
  return sectionName(section, (kind) => t(`section.builtIn.${kind}`));
}
