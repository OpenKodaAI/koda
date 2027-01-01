import type { ContextServices } from '../context-services';
import { type Implementer, notImplemented } from './shared';

export function contextAccounts(os: Implementer, services: ContextServices = {}) {
  const agents = services.agents;
  const profile = services.profile;
  const app = services.app;
  const context = services.context;
  return {
    agents: {
      storage: os.agents.storage.handler(
        agents
          ? ({ input, context: caller }) => agents.storage(input, caller)
          : notImplemented('agents.storage'),
      ),
      export: os.agents.export.handler(
        agents
          ? ({ input, context: caller }) => agents.export(input, caller)
          : notImplemented('agents.export'),
      ),
      importStage: os.agents.importStage.handler(
        agents
          ? ({ input, context: caller }) => agents.importStage(input, caller)
          : notImplemented('agents.importStage'),
      ),
      importCommit: os.agents.importCommit.handler(
        agents
          ? ({ input, context: caller }) => agents.importCommit(input, caller)
          : notImplemented('agents.importCommit'),
      ),
      importDiscard: os.agents.importDiscard.handler(
        agents
          ? ({ input, context: caller }) => agents.importDiscard(input, caller)
          : notImplemented('agents.importDiscard'),
      ),
      importReviews: os.agents.importReviews.handler(
        agents
          ? ({ input, context: caller }) => agents.importReviews(input, caller)
          : notImplemented('agents.importReviews'),
      ),
    },
    profile: {
      setAvatar: os.profile.setAvatar.handler(
        profile
          ? ({ input, context: caller }) => profile.setAvatar(input, caller)
          : notImplemented('profile.setAvatar'),
      ),
    },
    app: {
      pickGrants: os.app.pickGrants.handler(
        app
          ? ({ input, context: caller }) => app.pickGrants(input, caller)
          : notImplemented('app.pickGrants'),
      ),
    },
    context: {
      usage: os.context.usage.handler(
        context
          ? ({ input, context: caller }) => context.usage(input, caller)
          : notImplemented('context.usage'),
      ),
      compactions: os.context.compactions.handler(
        context
          ? ({ input, context: caller }) => context.compactions(input, caller)
          : notImplemented('context.compactions'),
      ),
      summary: os.context.summary.handler(
        context
          ? ({ input, context: caller }) => context.summary(input, caller)
          : notImplemented('context.summary'),
      ),
      inspect: os.context.inspect.handler(
        context
          ? ({ input, context: caller }) => context.inspect(input, caller)
          : notImplemented('context.inspect'),
      ),
      compact: os.context.compact.handler(
        context
          ? ({ input, context: caller }) => context.compact(input, caller)
          : notImplemented('context.compact'),
      ),
    },
  };
}
