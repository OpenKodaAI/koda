import type { AgentMood } from '@/domain';

export type MoodTone = 'neutral' | 'warning' | 'danger' | 'success' | 'ai' | 'info';

/** Badge tone for a mood: yellow for working/needs-you, red for failed, green for done. */
export const moodTone: Record<AgentMood, MoodTone> = {
  idle: 'neutral',
  thinking: 'ai',
  working: 'warning',
  speaking: 'info',
  success: 'success',
  error: 'danger',
  waiting: 'warning',
  sleeping: 'neutral',
};
