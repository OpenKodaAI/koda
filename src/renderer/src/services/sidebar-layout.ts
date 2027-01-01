import type { SidebarSection } from '@/domain';
import { sidebarSections } from '../mocks/workspace';
import { KODA_TARGET } from './target';

/** The built-in sections every layout starts with (L30 §5.10): names are the English defaults. */
const BUILT_IN: SidebarSection[] = [
  { id: 'sec-agents', name: 'Agents', kind: 'agents', collapsed: false, items: [] },
  { id: 'sec-channels', name: 'Channels', kind: 'channels', collapsed: false, items: [] },
  { id: 'sec-projects', name: 'Projects', kind: 'projects', collapsed: false, items: [] },
];

/**
 * The sidebar layout a device starts with before `koda.sidebar` holds one. It replaces the legacy
 * `services.sidebar.sections` (L30 §5.3): the layout is the renderer's, the rows come from the
 * lists. The web target keeps the fixture layout (its "Launch" section) so the demo reads the same;
 * every other target starts from the three built-in sections, filled by placement.
 */
export function defaultSidebarLayout(): SidebarSection[] {
  const sections = __KODA_TARGET__ === 'web' && KODA_TARGET === 'web' ? sidebarSections : BUILT_IN;
  return sections.map((section) => ({ ...section, items: [...section.items] }));
}
