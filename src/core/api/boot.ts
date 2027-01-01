import type { Principal } from '@koda/contracts/principal';
import type { Boot, Hello } from '@koda/contracts/rpc';
import { ListInputSchema as AgentListInputSchema } from '@koda/contracts/rpc/agents';
import { ListInputSchema as ConversationListInputSchema } from '@koda/contracts/rpc/conversations';
import type { AgentsFacade } from './routes/agents';
import type { ConversationsFacade } from './routes/conversations';
import type { SettingsFacade } from './routes/settings';

export interface BootDeps {
  hello(principal: Principal): Hello;
  settings: SettingsFacade;
  agents: AgentsFacade | undefined;
  conversations: ConversationsFacade | undefined;
}

const EMPTY_PAGE = { items: [], nextCursor: null };

/**
 * `system.boot` (L01 §3.3): one round trip for first paint. Each part comes from its module's
 * facade; settings, onboarding and profile come from the settings module (always composed), and
 * until a module lands its part is the contract's empty value (empty sidebar pages). `status` is
 * `null` until M3.
 */
export function createBoot(deps: BootDeps): (principal: Principal) => Promise<Boot> {
  return async (principal) => {
    const [settings, onboarding, profile, agents, conversations] = await Promise.all([
      deps.settings.all(principal),
      deps.settings.onboardingStatus(),
      deps.settings.profile(),
      deps.agents ? deps.agents.list(AgentListInputSchema.parse({}), principal) : EMPTY_PAGE,
      deps.conversations
        ? deps.conversations.list(ConversationListInputSchema.parse({}), principal)
        : EMPTY_PAGE,
    ]);
    return {
      hello: deps.hello(principal),
      settings,
      onboarding,
      profile,
      sidebar: { agents, conversations },
      status: null,
    };
  };
}
