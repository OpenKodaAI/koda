import { TOOL_ACCESS_LEVELS } from '@koda/contracts/entities/agent-parts';
import { byOrder, defaultEntry } from './helpers';

const lowerAccess = byOrder(TOOL_ACCESS_LEVELS);
const requirePrompt = byOrder([1, 0]);
const disableException = byOrder([0, 1]);
export const integrationGrantsEntry = defaultEntry({
  table: 'integration_grants',
  owner: 'L16 §2.2',
  key: ['grant_key'],
  columns: ['access', 'ask_first', 'reply_in_place'],
  defaults: { access: 'off', ask_first: 1, reply_in_place: 0 },
  // A missing grant permits nothing, including after an agent has been deleted.
  restoresDeleted: () => false,
  narrower: (column, a, b) => {
    if (column === 'access') return lowerAccess(a, b);
    return column === 'ask_first' ? requirePrompt(a, b) : disableException(a, b);
  },
});
