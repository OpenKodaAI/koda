import { terminalAuthorization } from './authorization';
import { monitorPorts } from './port-monitor';
import { monitorHostPorts } from './host-ports';
import { AsyncIteratorClass } from '@orpc/contract';
import {
  TerminalSignInNoticeSchema,
  type TerminalSignInNotice,
  type TerminalView,
} from '@koda/contracts/entities/terminals';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../kernel';
import { terminalRows } from './rows';
import { terminalEnd } from './output';
import { terminalRuntime } from './runtime';
import { checkLink } from './tmux';
import type { TerminalDeps, TerminalSessions } from './ports';

export function createTerminals(d: TerminalDeps): TerminalSessions {
  const rows = terminalRows(d);
  const monitor = monitorPorts(d);
  const access = terminalAuthorization(d);
  const hostPorts = monitorHostPorts(d, monitor.activityChanged);
  const runtime = terminalRuntime(d, rows, monitor, hostPorts, access);
  const { running, pending, launch } = runtime;
  function changeNotice(id: string, port: number, notice?: TerminalSignInNotice) {
    const active = running.get(id);
    if (!active?.notices || active.input.aborted) return;
    const notices = active.notices;
    const previous = notices.get(port);
    if (!notice && !previous) return;
    if (notice && previous && previous.params.deviceCommand === notice.params.deviceCommand) return;
    d.db.write((tx) => {
      tx.afterCommit(() => {
        if (notice) notices.set(port, notice);
        else notices.delete(port);
      });
      rows.changed(tx, id);
    });
  }
  function projected(row: TerminalView) {
    const active = running.get(row.id);
    const generation = active?.generation;
    const notices = row.state === 'running' && !active?.input.aborted ? active?.notices : undefined;
    const remoteInput = access.list(row.id);
    return {
      ...row,
      ...(notices?.size ? { signInNotices: [...notices.values()] } : {}),
      ...(generation === undefined ? {} : { generation }),
      ...(remoteInput.length ? { remoteInput } : {}),
    };
  }
  function allowed(row: TerminalView, caller: ConnectionCaller) {
    return (
      !caller.principal.startsWith('agent:') &&
      (row.kind !== 'signin' || caller.principal === 'local-desktop')
    );
  }
  function get(id: string, caller: ConnectionCaller) {
    const row = rows.requireRow(id);
    if (!allowed(row, caller)) throw new KodaError('rpc.forbidden');
    return row;
  }
  function active(id: string, caller: ConnectionCaller) {
    const row = get(id, caller);
    const item = running.get(id);
    if (row.state === 'lost' || row.state === 'reattaching') throw new KodaError('terminal.lost');
    if (!item || (caller.principal === 'local-desktop' && item.input.aborted))
      throw new KodaError('terminal.exited');
    checkLink(d, item.link);
    return item;
  }
  function ok(changeSeq = d.feed.head()) {
    return { value: { ok: true as const }, changeSeq };
  }
  function started({ id, changeSeq }: { id: string; changeSeq: number }) {
    return { value: projected(rows.requireRow(id)), changeSeq };
  }
  async function restart(id: string, caller: ConnectionCaller) {
    const user = get(id, caller);
    if (user.state !== 'exited' || runtime.busy(id)) throw new KodaError('rpc.invalid_input');
    return access.run(caller, { path: 'code.restartTerminal', id }, async (check) =>
      started(await runtime.restart(user, { check, request: caller.signal, by: caller.principal })),
    );
  }
  async function terminate(
    path: 'code.killTerminal' | 'code.closeTerminal',
    id: string,
    caller: ConnectionCaller,
  ) {
    const row = get(id, caller);
    return access.run(
      caller,
      { path, id },
      async () => ok(await runtime.end(id, path === 'code.closeTerminal')),
      row.state === 'running' ? running.get(id) : undefined,
      runtime.busy(id) ? undefined : row,
    );
  }
  async function* stored(row: TerminalView) {
    const data = row.kind === 'signin' ? '' : await rows.read(row.id);
    yield { type: 'snapshot', value: { kind: 'snapshot', seq: 0, data }, cursor: 0 } as const;
    yield* terminalEnd(row.state === 'exited' ? row.exitCode : 'lost');
  }
  return {
    current(id) {
      const row = rows.current(id);
      return row && projected(row);
    },
    signInNotice({ terminalId, ...value }) {
      const notice = TerminalSignInNoticeSchema.parse(value);
      changeNotice(terminalId, notice.params.port, notice);
    },
    signInNoticeCleared({ terminalId, port }) {
      changeNotice(terminalId, port);
    },
    async spawnForSignIn(login) {
      const { id, exited } = await launch({ login });
      return { id, exited };
    },
    async runScript(script) {
      const { id, exited } = await launch({ script });
      return { id, exitCode: await exited };
    },
    ports: monitor.ports,
    pids: monitor.pids,
    listeners: monitor.listeners,
    hostListeners: hostPorts.listeners,
    onPortsChanged: monitor.onPortsChanged,
    activeCount: runtime.activeCount,
    async closeHost(hostId) {
      const there = rows.list().filter((row) => row.hostId === hostId);
      await Promise.allSettled(there.map(({ id }) => runtime.end(id, true)));
    },
    close: runtime.shutdown,
    service: {
      listTerminals: ({ worktreeId }, caller) =>
        rows
          .list(worktreeId)
          .filter((row) => allowed(row, caller))
          .map(projected),
      async createTerminal(user, caller) {
        const target = { ...user };
        return access.run(
          caller,
          { path: 'code.createTerminal', target: d.redactor.redactValue(target) },
          async (check) =>
            started(
              await launch(
                { user: target, by: caller.principal },
                { check, request: caller.signal },
              ),
            ),
        );
      },
      restartTerminal: ({ id }, caller) => restart(id, caller),
      writeTerminal({ id, data }, caller) {
        const live = active(id, caller);
        const send = () => {
          checkLink(d, live.link);
          live.proc.write(Buffer.from(data));
        };
        if (caller.principal === 'local-desktop') {
          send();
          return ok();
        }
        return access
          .run(
            caller,
            { path: 'code.writeTerminal', id, bytes: Buffer.byteLength(data) },
            send,
            live,
          )
          .then(() => ok());
      },
      resizeTerminal({ id, cols, rows: height }, caller) {
        const size = { cols, rows: height };
        active(id, caller).pty.resize(size);
        return ok(rows.update(id, size));
      },
      renameTerminal({ id, title }, caller) {
        get(id, caller);
        return ok(rows.update(id, { title: d.redactor.redact(title).text.slice(0, 256) }));
      },
      killTerminal: ({ id }, caller) => terminate('code.killTerminal', id, caller),
      closeTerminal: ({ id }, caller) => terminate('code.closeTerminal', id, caller),
      async attachTerminal({ id, after, generation }, caller) {
        await pending.get(id)?.started;
        const row = get(id, caller);
        const cancel = new AbortController();
        const signal = caller.signal
          ? AbortSignal.any([caller.signal, cancel.signal])
          : cancel.signal;
        const live = row.state === 'running' ? running.get(id) : undefined;
        const resume = generation === live?.generation ? after : undefined;
        const reader = live?.output.attach(resume, { ...caller, signal }) ?? stored(row);
        return new AsyncIteratorClass(
          () => reader.next(),
          async () => {
            cancel.abort();
            await reader.return(undefined);
          },
        );
      },
    },
  };
}
