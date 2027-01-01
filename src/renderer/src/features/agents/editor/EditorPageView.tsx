import { motion } from 'motion/react';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { fadeUp, useVariants } from '@/design-system/motion';
import { useScrollToSection } from '@/shared/hooks/use-scroll-to-section';
import { pageOf, type EditorSection } from '../lib/sections';
import { ArtifactsSection } from '../sections/ArtifactsSection';
import { IdentitySection } from '../sections/IdentitySection';
import { InstructionsSection } from '../sections/InstructionsSection';
import { KnowledgeSection } from '../sections/KnowledgeSection';
import { LimitsSection } from '../sections/LimitsSection';
import { MemorySection } from '../sections/MemorySection';
import { ModelSection } from '../sections/ModelSection';
import { OverviewSection } from '../sections/OverviewSection';
import { PermissionsSection } from '../sections/PermissionsSection';
import { RoutinesSection } from '../sections/RoutinesSection';
import { AloneContext } from '../sections/section-context';
import { SkillsSection } from '../sections/SkillsSection';
import { StorageSection } from '../sections/StorageSection';
import { ToolsSection } from '../sections/ToolsSection';

export interface EditorPageViewProps {
  section: EditorSection;
  onCloseAudience?: (() => void) | undefined;
}

/** One page of the agent: its sections under each other. A link to a later one scrolls to it. */
export function EditorPageView({ section, onCloseAudience }: EditorPageViewProps) {
  const { t } = useTranslation('agents');
  const variants = useVariants(fadeUp);
  const root = useRef<HTMLDivElement>(null);
  const page = pageOf(section);
  const alone = page.sections.length === 1;
  useScrollToSection(root, section === page.sections[0] ? undefined : section, page.id);

  const views: Record<EditorSection, () => ReactNode> = {
    overview: () => <OverviewSection />,
    identity: () => <IdentitySection />,
    instructions: () => <InstructionsSection />,
    model: () => <ModelSection />,
    limits: () => <LimitsSection />,
    knowledge: () => <KnowledgeSection />,
    memory: () => <MemorySection />,
    tools: () => <ToolsSection />,
    skills: () => <SkillsSection />,
    routines: () => <RoutinesSection />,
    artifacts: () => <ArtifactsSection />,
    storage: () => <StorageSection />,
    permissions: () => <PermissionsSection onCloseAudience={onCloseAudience} />,
  };

  return (
    <motion.div
      key={page.id}
      ref={root}
      variants={variants}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-12"
    >
      {alone ? null : (
        <h2 className="-mb-4 text-2xl font-semibold tracking-tight">{t(`pages.${page.id}`)}</h2>
      )}
      <AloneContext value={alone}>
        {page.sections.map((id) => (
          <div key={id} data-section={id} className="scroll-mt-6">
            {views[id]()}
          </div>
        ))}
      </AloneContext>
    </motion.div>
  );
}
