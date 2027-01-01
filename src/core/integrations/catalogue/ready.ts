/**
 * Entries whose own code is connected although the milestone of their row is a later one (R4132).
 * Each owner adds its entry in the commit that connects it.
 */
export const READY_CONNECTORS: ReadonlySet<string> = new Set([
  'discord',
  'telegram',
  'webhook',
  'whatsapp',
]);
