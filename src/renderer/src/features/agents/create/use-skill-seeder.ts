import { useTranslation } from 'react-i18next';
import { seedSkills } from '../lib/skills';
import type { SkillSeeder } from '../lib/creation';
import { useSkillLibrary } from '../skills/use-skill-library';

/** Seeds a new agent's own skills from template names, using the loaded library. */
export function useSkillSeeder(): SkillSeeder {
  const { t } = useTranslation('agents');
  const { skills } = useSkillLibrary();
  return (names) =>
    seedSkills(names, skills, (title) => t('skills.templateDescription', { title }));
}
