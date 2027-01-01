/** How much of what an agent does the chat shows, from the least to the most. */
export const activityDetails = ['compact', 'normal', 'verbose'] as const;

export type ActivityDetail = (typeof activityDetails)[number];
