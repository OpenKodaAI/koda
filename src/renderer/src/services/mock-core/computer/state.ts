import type {
  ComputerSessionView,
  ComputerStatus,
  PageDialog,
  TakeoverInput,
} from '@koda/contracts/entities/computer';
import type { RunView } from '@koda/contracts/entities/session';
import type { SecretMeta } from '@koda/contracts/entities/vault';
import type { ComputerEndReason, ComputerPause } from '@koda/contracts/views/computer';
import { decodeBase64 } from '../../binary';
import type { OutputOf } from '../../procedures';
import type { MockHost } from '../hosts/state';
import { fail } from '../kernel';
import type { MockState } from '../state';
import { SAMPLE_PAGE, SAMPLE_SCREEN } from './pictures';
import { MockPlatform } from './platform';
import { MockProfiles } from './profiles';

export type ComputerAction = OutputOf<'computer.sessions.frames'>['items'][number];

/** The last action of a session can be the click, and its answer arrives after the end. */
const AFTER_END_MS = 1_000;

export interface MockSession {
  view: ComputerSessionView;
  /** From the answer to the question that starts it, not before. */
  controlled: boolean;
  actions: ComputerAction[];
  viewers: { clientId: string; wake: () => void }[];
  inputs: Set<string>;
  /** What its page asks the person during a take-over (L23 §5.8). */
  asks: { dialog?: PageDialog; fileRefused?: true };
}

/**
 * Computer use of the mock Core (L23 §4.1): the states and the refusals of the Core, without a
 * browser and without a screen. Scripted runs drive it (`simulator/computer-tools.ts`).
 */
export class MockComputer {
  readonly profiles: MockProfiles;
  private dialogs = 0;
  private readonly sessions = new Map<string, MockSession>();
  private readonly watchers = new Set<(session: MockSession) => void>();
  readonly platform: MockPlatform;
  /** Calls that the system refused, for one item in the inbox (L25 §5.2). */
  missing: { count: number; at: string } | undefined;

  constructor(
    private readonly state: MockState,
    installed: boolean,
  ) {
    this.platform = new MockPlatform(state, installed);
    this.profiles = new MockProfiles(state, () => this.live());
  }

  onChange(watch: (session: MockSession) => void): () => void {
    this.watchers.add(watch);
    return () => this.watchers.delete(watch);
  }

  live(): ComputerSessionView[] {
    return this.list().filter(({ state }) => state !== 'ended');
  }

  /** Newest first. */
  list(): ComputerSessionView[] {
    return [...this.sessions.values()].map(({ view }) => view).reverse();
  }

  known(id: string): MockSession {
    return this.sessions.get(id) ?? fail('computer.not_found', id);
  }

  need(id: string): MockSession {
    const session = this.known(id);
    if (session.view.state === 'ended') fail('computer.ended', id);
    return session;
  }

  of(runId: string, kind?: ComputerSessionView['kind']): MockSession | undefined {
    return [...this.sessions.values()].find(
      ({ view }) =>
        view.runId === runId &&
        (kind === undefined || view.kind === kind) &&
        view.state !== 'ended',
    );
  }

  start(
    run: Pick<RunView, 'id' | 'agentId' | 'conversationId' | 'sessionTaint'>,
    kind: ComputerSessionView['kind'],
  ): MockSession {
    const desktop = kind === 'desktop';
    const hostId = this.hostOf(run)?.id;
    const busy = (view: ComputerSessionView) => view.kind === kind && view.hostId === hostId;
    if (desktop && this.live().some(busy)) fail('computer.busy');
    const session: MockSession = {
      view: {
        id: this.state.kernel.newId('cus'),
        kind,
        state: desktop ? 'awaiting_approval' : 'active',
        agentId: run.agentId,
        runId: run.id,
        conversationId: run.conversationId,
        // A profile of the browser of a host is on that host.
        ...(hostId ? { hostId } : desktop ? {} : { profileId: this.profiles.of(run.agentId) }),
        askEveryAction: run.sessionTaint === 'tainted',
        actionCount: 0,
        startedAt: this.state.kernel.iso(),
      },
      controlled: false,
      actions: [],
      viewers: [],
      inputs: new Set(),
      asks: {},
    };
    this.sessions.set(session.view.id, session);
    this.changed(session);
    return session;
  }

  /** The host of the runs of a conversation, when it has one. */
  hostOf({ conversationId }: Pick<RunView, 'conversationId'>): MockHost | undefined {
    const { hostId } = this.state.conversations.get(conversationId) ?? {};
    return hostId && this.state.hosts.rows.get(hostId);
  }

  /** The sign-in that an agent fills in. A host gets only one that the person allowed there. */
  signIn(onHost: boolean): SecretMeta | undefined {
    return [...this.state.secrets.values()].find(
      ({ kind, allowOnHosts }) => kind === 'login' && (allowOnHosts || !onHost),
    );
  }

  /** `approvals.answer` needs a click of the person (L23 §5.7). */
  controlled(): boolean {
    const since = this.state.kernel.now() - AFTER_END_MS;
    return [...this.sessions.values()].some(({ controlled, view }) => {
      if (!controlled) return false;
      if (view.endedAt === undefined) return true;
      return view.actionCount > 0 && Date.parse(view.endedAt) > since;
    });
  }

  set(
    session: MockSession,
    state: ComputerSessionView['state'],
    patch: Partial<ComputerSessionView> = {},
  ): void {
    const { pausedBy: _by, takeover: _takeover, ...rest } = session.view;
    session.view = { ...rest, state, ...patch };
    session.asks = {};
    this.changed(session);
  }

  /** One action of the agent. The answer is the picture after it. A denied one has none. */
  act(
    session: MockSession,
    action: Pick<ComputerAction, 'class' | 'action' | 'result'>,
    url?: string,
  ): ComputerAction['frame'] {
    const { files, kernel } = this.state;
    const { kind, id, actionCount } = session.view;
    const n = actionCount + 1;
    if (action.result === 'denied') {
      session.view = { ...session.view, actionCount: n };
      session.actions.push({ n, at: kernel.iso(), ...action, hadPicture: false, frame: null });
      this.changed(session);
      return null;
    }
    const picture = kind === 'browser' ? SAMPLE_PAGE : SAMPLE_SCREEN;
    const { blobId } = picture;
    if (!files.blobs.has(blobId))
      files.store(
        { name: 'sample.jpg', bytes: decodeBase64(picture.jpeg), blobId, mime: 'image/jpeg' },
        id,
      );
    session.view = { ...session.view, actionCount: n, ...(url ? { url } : {}) };
    session.actions.push({ n, at: kernel.iso(), ...action, hadPicture: true, frame: blobId });
    this.changed(session);
    return blobId;
  }

  pause(session: MockSession, pausedBy: ComputerPause): void {
    this.set(session, 'paused', { pausedBy });
  }

  resume(id: string): MockSession {
    const session = this.need(id);
    if (session.view.state !== 'paused') fail('computer.not_paused', id);
    this.set(session, 'active');
    return session;
  }

  takeOver(session: MockSession, ask: { reasonKey: string; reason: string }): void {
    const { kernel } = this.state;
    const minutes = this.state.setting('computer.browser.takeOverMinutes') as number;
    const { url } = session.view;
    this.act(session, { class: 'takeover', action: 'take_over', result: 'ok' });
    this.set(session, 'taken_over', {
      takeover: {
        ...ask,
        ...(url ? { url } : {}),
        requestedAt: kernel.iso(),
        expiresAt: new Date(kernel.now() + minutes * 60_000).toISOString(),
      },
    });
    // The page of the demo asks when its address says so (`fixture:takeOverAsk`).
    const text = url && URL.canParse(url) ? new URL(url).searchParams.get('ask') : null;
    if (text) this.ask(session, { kind: 'confirm', text });
  }

  /** The page of a browser without a window asks the person. */
  ask(session: MockSession, dialog: Omit<PageDialog, 'id'>): void {
    session.asks.dialog = { id: `dialog-${++this.dialogs}`, ...dialog };
    for (const { wake } of session.viewers) wake();
  }

  refuseFile(session: MockSession): void {
    session.asks.fileRefused = true;
    for (const { wake } of session.viewers) wake();
  }

  taken(id: string): MockSession {
    const session = this.need(id);
    if (session.view.state !== 'taken_over' || session.view.kind !== 'browser')
      fail('computer.not_taken_over', id);
    return session;
  }

  /** What the person typed or clicked goes nowhere, not even into this memory. */
  input(id: string, clientId: string, inputId: string, event: TakeoverInput): void {
    const session = this.taken(id);
    if (session.viewers[0]?.clientId !== clientId) fail('computer.not_taken_over', id);
    if (event.kind === 'dialog' && session.asks.dialog?.id === event.id) delete session.asks.dialog;
    session.inputs.add(inputId);
    for (const { wake } of session.viewers) wake();
  }

  end(session: MockSession, endReason: ComputerEndReason): void {
    if (session.view.state === 'ended') return;
    const { profileId } = session.view;
    session.inputs.clear();
    if (profileId) this.profiles.used(profileId);
    this.set(session, 'ended', { endReason, endedAt: this.state.kernel.iso() });
  }

  /** A paused run keeps its browser and gives the screen back (R4534). */
  runEnded(runId: string, kind?: ComputerSessionView['kind']): void {
    for (const session of this.sessions.values())
      if (session.view.runId === runId && (kind === undefined || session.view.kind === kind))
        this.end(session, 'run_ended');
  }

  stop(id?: string): number {
    const targets = id === undefined ? [...this.sessions.values()] : [this.known(id)];
    const live = targets.filter(({ view }) => view.state !== 'ended');
    for (const session of live) this.end(session, 'stopped_by_user');
    return live.length;
  }

  status(): ComputerStatus {
    return this.platform.status(this.live());
  }

  permissionMissing(): void {
    const { kernel } = this.state;
    this.missing = { count: (this.missing?.count ?? 0) + 1, at: kernel.iso() };
    kernel.change('inbox', null);
  }

  dispose(): void {
    this.platform.dispose();
  }

  private changed(session: MockSession): void {
    this.state.kernel.change('computer', session.view.id);
    for (const watch of [...this.watchers]) watch(session);
  }
}
