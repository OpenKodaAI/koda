import type {
  AgentLiveItem,
  StatusSnapshotEntity,
  StatusWatchItem,
} from '@koda/contracts/entities/status';
import type { TodayUsage } from '@koda/contracts/entities/usage';
import type { Principal } from '@koda/contracts/principal';
import type { Focus } from '../../status';
import type { NeedsYouFacade } from '../../inbox';
import { notImplemented, type Implementer } from './shared';

export type { NeedsYouFacade };

function windowKey(connection: string, clientId: string) {
  return JSON.stringify([connection, clientId]);
}

/**
 * Package L (L10 §3.3 live facts, L21 §5.9.9 today, L22 status): `agents.live`, `usage.today` and
 * `status.*`, served by `core/agents/live`, `core/usage/today` and `core/status` through this
 * facade. Without it (a router built for a test) they stay `rpc.not_found` stubs. Package A's
 * `needsYou.*` is `needsYouRoutes` below.
 */
export interface LiveFacade {
  agentsLive(signal: AbortSignal, principal: Principal): AsyncGenerator<AgentLiveItem>;
  usageToday(): TodayUsage;
  statusSnapshot(principal: Principal, focus?: Focus): StatusSnapshotEntity;
  statusWatch(options: {
    clientId: string;
    principal: Principal;
    focus?: Focus | undefined;
    visible: boolean;
    focused: boolean;
    signal: AbortSignal;
  }): AsyncGenerator<StatusWatchItem>;
  statusSetFocus(clientId: string, focus: Focus, principal: Principal): void;
  statusSetVisibility(
    clientId: string,
    principal: Principal,
    state: { visible: boolean; focused: boolean; detail?: 'memory' | null | undefined },
  ): void;
  /** The change feed's head, the `changeSeq` of a command that writes nothing durable. */
  head(): number;
}

const never = new AbortController().signal;

export function liveRoutes(os: Implementer, live?: LiveFacade) {
  if (!live) {
    return {
      agents: { live: os.agents.live.handler(notImplemented('agents.live')) },
      usage: { today: os.usage.today.handler(notImplemented('usage.today')) },
      status: {
        snapshot: os.status.snapshot.handler(notImplemented('status.snapshot')),
        watch: os.status.watch.handler(notImplemented('status.watch')),
        setFocus: os.status.setFocus.handler(notImplemented('status.setFocus')),
        setVisibility: os.status.setVisibility.handler(notImplemented('status.setVisibility')),
      },
    };
  }
  const ok = () => ({ value: { ok: true as const }, changeSeq: live.head() });
  return {
    agents: {
      live: os.agents.live.handler(({ signal, context }) =>
        live.agentsLive(context.stream?.signal ?? signal ?? never, context.principal),
      ),
    },
    usage: { today: os.usage.today.handler(() => live.usageToday()) },
    status: {
      snapshot: os.status.snapshot.handler(({ input, context }) =>
        live.statusSnapshot(context.principal, input.focus),
      ),
      watch: os.status.watch.handler(({ input, signal, context }) =>
        live.statusWatch({
          clientId: windowKey(context.clientId, input.clientId),
          principal: context.principal,
          focus: input.focus,
          visible: input.visible,
          focused: input.focused,
          signal: context.stream?.signal ?? signal ?? never,
        }),
      ),
      setFocus: os.status.setFocus.handler(({ input, context }) => {
        live.statusSetFocus(
          windowKey(context.clientId, input.clientId),
          {
            conversationId: input.conversationId,
            worktreeId: input.worktreeId,
            project: input.project,
          },
          context.principal,
        );
        return ok();
      }),
      setVisibility: os.status.setVisibility.handler(({ input, context }) => {
        live.statusSetVisibility(windowKey(context.clientId, input.clientId), context.principal, {
          visible: input.visible,
          focused: input.focused,
          detail: input.detail,
        });
        return ok();
      }),
    },
  };
}

// --- Package A (wave 2): `needsYou.*` (L25 §3.1, R106) ---
/** `needsYou.list` and `needsYou.count`, served by the inbox module's needs-you projection. */
export function needsYouRoutes(os: Implementer, needsYou: NeedsYouFacade | undefined) {
  return {
    list: os.needsYou.list.handler(
      needsYou ? ({ input }) => needsYou.list(input) : notImplemented('needsYou.list'),
    ),
    count: os.needsYou.count.handler(
      needsYou ? () => needsYou.count() : notImplemented('needsYou.count'),
    ),
  };
}
// --- end package A ---
