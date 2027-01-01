import { isRemotePrincipal, type Principal } from '@koda/contracts/principal';
import type { ProjectFocus } from '@koda/contracts/rpc/live';
import type { FocusedCode } from './ports';
import type { SamplerMode } from './sampler';

export interface Focus {
  conversationId?: string | undefined;
  worktreeId?: string | undefined;
  project?: ProjectFocus | undefined;
}
export interface Visibility {
  visible: boolean;
  focused: boolean;
  detail?: 'memory' | null | undefined;
}
export interface Viewer {
  clientId: string;
  principal: Principal;
}
export type VisibleProject = (subject: ProjectFocus) => () => void;

/** Interest in one subject at a time. Without a subject it only lets go of the last one. */
function lease<T>(equal: (a: T, b: T) => boolean) {
  let held: { subject: T; release: () => void } | undefined;
  return (subject?: T, take?: (subject: T) => () => void) => {
    if (subject !== undefined && held && equal(subject, held.subject)) return;
    held?.release();
    held = undefined;
    if (subject === undefined || !take) return;
    try {
      held = { subject, release: take(subject) };
    } catch {
      // A removed repository must not interrupt the status stream. Retry on the next focus update.
    }
  };
}

interface State {
  principal: Principal;
  visible: boolean;
  focused: boolean;
  focus: Focus;
  detail: 'memory' | null;
  streams: number;
  /** A reader inside the Core, not a window. */
  internal: boolean;
  project: ReturnType<typeof lease<ProjectFocus>>;
  worktree: ReturnType<typeof lease<string>>;
}
const MAX_CLIENT_STATES = 64;
function same(a: ProjectFocus, b: ProjectFocus) {
  return a.repoId === b.repoId && a.number === b.number && a.pipelineId === b.pipelineId;
}

export function clientStates(deps: {
  visibleProject?: VisibleProject | undefined;
  code?: Pick<FocusedCode, 'follow' | 'ofConversation'> | undefined;
  /** What the open windows need from the sampler (L22 §4.1). */
  onMode?: ((mode: SamplerMode) => void) | undefined;
}) {
  const clients = new Map<string, State>();
  const key = ({ principal, clientId }: Viewer) => JSON.stringify([principal, clientId]);
  function state(viewer: Viewer) {
    const id = key(viewer);
    let entry = clients.get(id);
    if (entry) return entry;
    if (clients.size >= MAX_CLIENT_STATES) {
      // Unsubscribed focus can arrive before watch. Never evict a live stream.
      const idle = [...clients].find(([, s]) => s.streams === 0);
      if (idle) clients.delete(idle[0]);
    }
    entry = {
      principal: viewer.principal,
      visible: true,
      focused: true,
      focus: {},
      detail: null,
      streams: 0,
      internal: false,
      project: lease(same),
      worktree: lease((a, b) => a === b),
    };
    clients.set(id, entry);
    return entry;
  }

  /** The open worktree first, then the worktree of the open conversation (L22 §5.2). */
  function worktreeOf({ worktreeId, conversationId }: Focus): string | null {
    if (worktreeId !== undefined) return worktreeId;
    return conversationId === undefined
      ? null
      : (deps.code?.ofConversation(conversationId) ?? null);
  }

  /** Only a window on this computer that somebody can see starts work (R2374). */
  function update(s: State) {
    const looking = s.streams > 0 && s.visible && !s.internal && s.principal === 'local-desktop';
    const { code } = deps;
    s.project(looking ? s.focus.project : undefined, deps.visibleProject);
    s.worktree(
      looking ? (worktreeOf(s.focus) ?? undefined) : undefined,
      code && ((id) => code.follow(id)),
    );
    deps.onMode?.(mode());
  }

  /** A device gets no numbers of this computer, so it does not make the Core measure them. */
  function mode(): SamplerMode {
    const looking = [...clients.values()].filter(
      (s) => s.streams > 0 && s.visible && !s.internal && !isRemotePrincipal(s.principal),
    );
    if (looking.length === 0) return 'stopped';
    return looking.some((s) => s.detail === 'memory') ? 'detail' : 'background';
  }

  return {
    visible(viewer: Viewer) {
      return state(viewer).visible;
    },
    worktree(viewer: Viewer) {
      return worktreeOf(state(viewer).focus);
    },
    worktreeOf,
    watch(viewer: Viewer, input?: Visibility & { focus?: Focus | undefined }) {
      const s = state(viewer);
      if (input) {
        s.visible = input.visible;
        s.focused = input.focused;
        if (input.focus) s.focus = input.focus;
      } else s.internal = true;
      s.streams++;
      update(s);
      return () => {
        if (clients.get(key(viewer)) !== s) return;
        s.streams--;
        if (s.streams !== 0) return;
        clients.delete(key(viewer));
        update(s);
      };
    },
    focus(viewer: Viewer, focus: Focus) {
      const s = state(viewer);
      s.focus = focus;
      update(s);
    },
    visibility(viewer: Viewer, next: Visibility) {
      const s = state(viewer);
      const becameVisible = next.visible && !s.visible;
      s.visible = next.visible;
      s.focused = next.focused;
      if (next.detail !== undefined && viewer.principal === 'local-desktop') s.detail = next.detail;
      update(s);
      return becameVisible;
    },
    close() {
      for (const s of clients.values()) {
        s.project();
        s.worktree();
      }
      clients.clear();
      deps.onMode?.('stopped');
    },
  };
}
