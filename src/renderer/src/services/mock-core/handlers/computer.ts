import type { ComputerStatus, TakeoverInput } from '@koda/contracts/entities/computer';
import { fail, optionalKey, result, str } from '../kernel';
import { live, takeover } from '../computer/streams';
import type { MockContext, MockHandler, MockHandlers } from './types';

type Run = (input: Record<string, unknown>, ctx: MockContext) => unknown;

/** A command that a repeated key does not run twice. */
const once =
  (path: string, run: Run): MockHandler =>
  (input, ctx) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const value = run(input, ctx);
      return result(value, ctx.kernel.head);
    });

const sessionId = (input: Record<string, unknown>) => str(input, 'computerSessionId');
const streamId = (input: Record<string, unknown>) =>
  typeof input.streamId === 'string' ? input.streamId : undefined;

function page<T>(rows: T[], cursor: unknown, size: number) {
  const from = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isSafeInteger(from) || from < 0) fail('rpc.invalid_input', 'cursor');
  const next = from + size;
  return { items: rows.slice(from, next), nextCursor: next < rows.length ? String(next) : null };
}

/** `computer.*` (L23 §3.1). */
export const computerHandlers: MockHandlers = {
  'computer.status': (_input, ctx) => ctx.state.computer.status(),
  'computer.sessions.list': (input, ctx) => {
    const rows = ctx.state.computer
      .list()
      .filter(
        (row) =>
          (input.runId === undefined || row.runId === input.runId) &&
          (input.conversationId === undefined || row.conversationId === input.conversationId),
      );
    return page(rows, input.cursor, 100);
  },
  'computer.sessions.frames': (input, ctx) =>
    page(ctx.state.computer.known(sessionId(input)).actions, input.cursor, 200),
  'computer.live': (input, ctx) =>
    live(ctx.state.computer.need(sessionId(input)), streamId(input), ctx),
  'computer.stop': once('computer.stop', (input, ctx) => ({
    stopped: ctx.state.computer.stop(
      input.computerSessionId === undefined ? undefined : sessionId(input),
    ),
  })),
  'computer.resume': once(
    'computer.resume',
    (input, ctx) => ctx.state.computer.resume(sessionId(input)).view,
  ),
  'computer.takeover.view': (input, ctx) =>
    takeover(ctx.state.computer.taken(sessionId(input)), streamId(input), ctx),
  'computer.takeover.input': (input, ctx) => {
    ctx.state.computer.input(
      sessionId(input),
      ctx.clientId,
      str(input, 'inputId'),
      input['event'] as TakeoverInput,
    );
    return result({ ok: true }, ctx.kernel.head);
  },
  'computer.takeover.done': once('computer.takeover.done', (input, ctx) => {
    const { computer } = ctx.state;
    const session = computer.taken(sessionId(input));
    computer.set(session, 'active');
    return session.view;
  }),
  'computer.permissions.check': once(
    'computer.permissions.check',
    (_input, ctx) => ctx.state.computer.status().desktop.permissions,
  ),
  'computer.permissions.request': once('computer.permissions.request', (input, ctx) => {
    ctx.state.computer.platform.permit(
      str(input, 'kind') as keyof ComputerStatus['desktop']['permissions'],
    );
    return { openedSettings: true, relaunchRequired: false };
  }),
  'computer.browser.install': once('computer.browser.install', (_input, ctx) => {
    ctx.state.computer.platform.install();
    return { ok: true };
  }),
};

/** A profile command: the change is in the feed before it answers. */
const profile = (path: string, run: Run) =>
  once(path, (input, ctx) => {
    const value = run(input, ctx);
    ctx.kernel.change('computer', null);
    return value;
  });

/** `browser.profiles.*` (L23 §3.1). */
export const browserHandlers: MockHandlers = {
  'browser.profiles.list': (_input, ctx) => ctx.state.computer.profiles.list(),
  'browser.profiles.create': profile('browser.profiles.create', (input, ctx) =>
    ctx.state.computer.profiles.create(str(input, 'name')),
  ),
  'browser.profiles.rename': profile('browser.profiles.rename', (input, ctx) =>
    ctx.state.computer.profiles.rename(str(input, 'id'), str(input, 'name')),
  ),
  'browser.profiles.clearData': profile('browser.profiles.clearData', (input, ctx) =>
    ctx.state.computer.profiles.clear(str(input, 'id')),
  ),
  'browser.profiles.delete': profile('browser.profiles.delete', (input, ctx) => {
    ctx.state.computer.profiles.remove(str(input, 'id'));
    return { ok: true };
  }),
};
