import type { ContextCategoryId } from '@/domain';
import { hueColor } from '@/design-system/mascots';
import { chartSeries, hues } from '@/design-system/tokens';

/**
 * One colour per category, from the chart series and the shared hue scale. Neighbours in the
 * usual size order (messages, integrations, files, tools…) get contrasting hues.
 */
export const contextColors: Record<ContextCategoryId, string> = {
  messages: chartSeries[0],
  integrations: hueColor(hues.orange, { l: 0.74, c: 0.15 }),
  files: chartSeries[5],
  tools: chartSeries[1],
  instructions: chartSeries[2],
  knowledge: hueColor(hues.pink, { l: 0.72, c: 0.14 }),
  memory: chartSeries[3],
  skills: hueColor(hues.indigo, { l: 0.68, c: 0.14 }),
  subagents: chartSeries[4],
  system: hueColor(hues.lime, { l: 0.76, c: 0.13 }),
};

/** Diagonal stripes in the current text colour, for the auto-compact reserve. */
export const hatchStyle = {
  backgroundImage: 'repeating-linear-gradient(-45deg, currentColor 0 1px, transparent 1px 3.5px)',
} as const;
