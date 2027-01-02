import type { Migration } from './types';

/** The sampling temperature of an agent never reached a model, so the setting went (L10 §2, R5819). */
export const agentsDropTemperature: Migration = {
  id: '20270102000000_agents_drop_temperature',
  sql: `
ALTER TABLE agents DROP COLUMN temperature;
`,
};
