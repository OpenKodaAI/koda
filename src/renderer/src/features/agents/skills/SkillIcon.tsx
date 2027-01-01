import type { LucideProps } from 'lucide-react';
import { createElement } from 'react';
import { skillIcon } from '../lib/skill-icon';

export interface SkillIconProps extends LucideProps {
  skill: { name?: string; title: string };
}

/** What a skill makes or does, as an icon. */
export function SkillIcon({ skill, ...props }: SkillIconProps) {
  return createElement(skillIcon(skill), { 'aria-hidden': true, strokeWidth: 1.75, ...props });
}
