import type { OutputOf } from '@/services';
export type ImportReview = OutputOf<'agents.importStage'>['value'];
export type SkillImportReview = OutputOf<'skills.importStage'>['value'];
export type ReviewSkill = SkillImportReview['skills'][number];
export type SkillDetail = OutputOf<'skills.get'>;
