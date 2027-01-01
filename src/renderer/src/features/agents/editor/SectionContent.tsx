import { AnimatePresence, motion } from 'motion/react';
import { fadeUp, useVariants } from '@/design-system/motion';
import type { EditorSection } from '../lib/sections';
import { ArtifactsSection } from '../sections/ArtifactsSection';
import { DangerSection } from '../sections/DangerSection';
import { IdentitySection } from '../sections/IdentitySection';
import { InstructionsSection } from '../sections/InstructionsSection';
import { KnowledgeSection } from '../sections/KnowledgeSection';
import { LimitsSection } from '../sections/LimitsSection';
import { MemorySection } from '../sections/MemorySection';
import { ModelSection } from '../sections/ModelSection';
import { OverviewSection } from '../sections/OverviewSection';
import { PermissionsSection } from '../sections/PermissionsSection';
import { RoutinesSection } from '../sections/RoutinesSection';
import { SkillsSection } from '../sections/SkillsSection';
import { StorageSection } from '../sections/StorageSection';
import { ToolsSection } from '../sections/ToolsSection';

export interface SectionContentProps {
  section: EditorSection;
  onCloseAudience?: (() => void) | undefined;
  onSelectSection: (section: EditorSection) => void;
}

export function SectionContent({ section, onSelectSection, onCloseAudience }: SectionContentProps) {
  const variants = useVariants(fadeUp);
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={section} variants={variants} initial="hidden" animate="visible" exit="exit">
        {section === 'overview' ? <OverviewSection onSelectSection={onSelectSection} /> : null}
        {section === 'identity' ? <IdentitySection /> : null}
        {section === 'instructions' ? <InstructionsSection /> : null}
        {section === 'model' ? <ModelSection /> : null}
        {section === 'memory' ? <MemorySection /> : null}
        {section === 'knowledge' ? <KnowledgeSection /> : null}
        {section === 'tools' ? <ToolsSection /> : null}
        {section === 'skills' ? <SkillsSection /> : null}
        {section === 'routines' ? <RoutinesSection /> : null}
        {section === 'artifacts' ? <ArtifactsSection /> : null}
        {section === 'storage' ? <StorageSection /> : null}
        {section === 'permissions' ? (
          <PermissionsSection onCloseAudience={onCloseAudience} />
        ) : null}
        {section === 'limits' ? <LimitsSection /> : null}
        {section === 'danger' ? <DangerSection /> : null}
      </motion.div>
    </AnimatePresence>
  );
}
