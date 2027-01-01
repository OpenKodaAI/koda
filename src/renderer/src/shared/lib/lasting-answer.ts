/** Whether an answer to an approval goes beyond this one time (L09 §5.8 item 4). */
export const lasts = (option: string): boolean =>
  option === 'allow-session' || option === 'always-allow';
