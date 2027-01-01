import { AsyncIteratorClass } from '@orpc/contract';
import * as z from 'zod';
import type { ComputerServices } from '@koda/contracts/rpc/connection-service';
import type { ComputerStatus } from '@koda/contracts/entities/computer';
import { COMPUTER_EVENT_PAYLOADS } from '@koda/contracts/entities/computer-events';
import {
  SESSION_PAGE,
  toView,
  type DesktopPlatform,
  type Frames,
  type LiveEvent,
  type SessionService,
} from '../../computer';
import { KodaError, toIso } from '../../kernel';
import type { Kernel } from './types';

const FRAME_PAGE = 200;
const SessionCursor = z.tuple([z.int().min(0), z.string().max(64)]);
const FrameCursor = z.int().min(0);

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode<S extends z.ZodType>(schema: S, text: string): z.infer<S> {
  try {
    return schema.parse(JSON.parse(Buffer.from(text, 'base64url').toString()));
  } catch {
    throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
  }
}

/** No screen here: nothing to grant and nothing to press. */
const NO_PERMISSIONS = { screen: 'unsupported', accessibility: 'unsupported' } as const;

type Services = Required<
  Pick<
    NonNullable<ComputerServices['computer']>,
    'status' | 'sessions' | 'live' | 'stop' | 'resume' | 'permissions'
  >
>;

/** `computer.*` of the sessions (L23 §3.1). */
export function sessionServices(
  k: Kernel,
  deps: {
    sessions: SessionService;
    frames: Pick<Frames, 'kept'>;
    live: { open(id: string, signal: AbortSignal): AsyncGenerator<LiveEvent> };
    desktop: DesktopPlatform | undefined;
    enabled(): boolean;
    browser(): ComputerStatus['browser'];
  },
): Services {
  const { sessions, desktop } = deps;
  const { rows } = sessions.machine;
  const actions = k.db.conn.prepare<
    [{ sessionId: string; runId: string; id: string; after: number }],
    { payload: string; at: number }
  >(
    `SELECT payload, at FROM session_events
      WHERE session_id = @sessionId AND run_id = @runId AND type = 'computer.action'
        AND json_extract(payload, '$.computerSessionId') = @id
        AND json_extract(payload, '$.n') > @after
      ORDER BY seq LIMIT ${FRAME_PAGE + 1}`,
  );
  const Action = COMPUTER_EVENT_PAYLOADS['computer.action'];

  return {
    async status() {
      return {
        browser: deps.browser(),
        desktop: {
          enabled: deps.enabled(),
          experimental: true,
          platformSupport: desktop?.support() ?? 'unavailable',
          permissions: (await desktop?.permissions({ test: false })) ?? NO_PERMISSIONS,
          hotkeyRegistered: desktop?.hotkeyRegistered() ?? false,
          needsRelaunch: sessions.needsRelaunch(),
        },
        live: [...sessions.live()].slice(0, 64),
      };
    },
    sessions: {
      list({ runId, conversationId, cursor }) {
        const [at, id] = cursor === undefined ? [null, null] : decode(SessionCursor, cursor);
        const found = rows.page({
          runId: runId ?? null,
          conversationId: conversationId ?? null,
          at,
          id,
        });
        const page = found.slice(0, SESSION_PAGE);
        const last = page.at(-1);
        return {
          items: page.map((row) => sessions.get(row.id) ?? toView(row)),
          nextCursor:
            found.length > SESSION_PAGE && last ? encode([last.started_at, last.id]) : null,
        };
      },
      frames({ computerSessionId: id, cursor }) {
        const session = rows.get(id);
        if (!session) throw new KodaError('computer.not_found');
        const found = actions.all({
          id,
          sessionId: session.session_id,
          runId: session.run_id,
          after: cursor === undefined ? 0 : decode(FrameCursor, cursor),
        });
        const items = found.slice(0, FRAME_PAGE).map(({ payload, at }) => {
          const action = Action.parse(JSON.parse(payload));
          const frame = action.afterFrame ?? action.beforeFrame;
          return {
            n: action.n,
            at: toIso(at),
            class: action.class,
            action: action.action,
            result: action.result,
            hadPicture: frame !== undefined,
            frame: frame && deps.frames.kept(id, frame) ? frame : null,
          };
        });
        const last = items.at(-1);
        return { items, nextCursor: found.length > FRAME_PAGE && last ? encode(last.n) : null };
      },
    },
    live({ computerSessionId }, { signal }) {
      const watching = deps.live.open(computerSessionId, signal ?? new AbortController().signal);
      return new AsyncIteratorClass(
        () => watching.next(),
        async () => void (await watching.return(undefined)),
      );
    },
    permissions: {
      async check() {
        const value = (await desktop?.permissions({ test: true })) ?? NO_PERMISSIONS;
        // The test can change what `computer.status` says, and nothing else tells the windows.
        const changed = k.db.write((tx) =>
          k.feed.append(tx, [{ topic: 'computer', entityId: null, op: 'invalidate' }]),
        );
        return { value, changeSeq: changed };
      },
      async request({ kind }) {
        const value = (await desktop?.host.call('computer.requestPermission', { kind })) ?? {
          openedSettings: false,
          relaunchRequired: false,
        };
        return { value, changeSeq: k.feed.head() };
      },
    },
    async stop({ computerSessionId: id }) {
      let stopped: number;
      if (id === undefined) stopped = await sessions.endAll('stopped_by_user');
      else {
        const lives = sessions.machine.live.has(id);
        // Rejects for a session that never was.
        await sessions.end(id, 'stopped_by_user');
        stopped = lives ? 1 : 0;
      }
      return { value: { stopped }, changeSeq: k.feed.head() };
    },
    async resume({ computerSessionId }, { principal }) {
      const value = await sessions.resume(computerSessionId, principal);
      return { value, changeSeq: k.feed.head() };
    },
  };
}
