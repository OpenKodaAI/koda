import type { createMockCore } from '../index';
import { fixtureId } from '../kernel';

/** Nova leads the demo team, and the lead cannot be deleted while others work (L10 §5.11). */
export const passLead = (core: ReturnType<typeof createMockCore>) =>
  core.client.settings.set({ key: 'workspace.leadAgentId', value: fixtureId('agt', 'sage') });
