import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../../kernel';
import type { SignInCallbacks } from '../../terminals';
import type { RuntimesService } from '../ports';
import { canonicalHost, type Discovery } from './detection';
import { binding, credential, type Login } from './credentials';
import { launch } from './launch';
import type { accounts } from './accounts';
import type { InstallDeps, Machine } from './ports';
import { isolatedEnv } from './local';
import { withVariables } from './variables';

const searchPath = ({ env: { PATH: path } }: Machine) => (path ? { path } : {});

export function terminals(
  d: InstallDeps,
  s: Discovery,
  login: Pick<ReturnType<typeof accounts>, 'detect' | 'probe' | 'refresh'>,
  closed: AbortSignal,
): Pick<RuntimesService, 'signIn' | 'openInstaller'> {
  function callbacks(row: Login, machine: Machine): SignInCallbacks {
    const forward = machine.forward?.bind(machine);
    const notice = d.signInNotice?.bind(d);
    if (!forward || !notice) throw new KodaError('host.offline');
    const expected = binding(row);
    const deviceCommand =
      row.installation === 'codex' ? s.definition(row.installation).deviceCommand : undefined;
    return {
      signal: closed,
      check() {
        if (closed.aborted) throw new KodaError('runtime.killed');
        s.active(row.installation);
        if (binding(credential(d, row.id)) !== expected)
          throw new KodaError('runtime.blocked_by_policy');
      },
      forward,
      busy(terminalId, port) {
        notice({
          terminalId,
          code: 'runtime.sign_in_port_busy',
          params: { port, ...(deviceCommand ? { deviceCommand } : {}) },
        });
      },
      clear(terminalId, port) {
        d.signInNoticeCleared?.({ terminalId, port });
      },
    };
  }
  return {
    async signIn({ credentialId: id }) {
      const row = credential(d, id);
      const host = row.host_id;
      await s.ensure(row.installation, host);
      if (closed.aborted) throw new KodaError('runtime.killed');
      const m = s.machine(host);
      const target = host ? { hostId: host, callbacks: callbacks(row, m) } : {};
      const scratch = await m.scratch(d.ids.ulid());
      try {
        const interactive = row.installation.startsWith('acp:');
        const args = interactive ? (await login.probe(id)).terminalArgs : [];
        if (!args) throw new KodaError('runtime.blocked_by_policy');
        const cmd = launch(d, s, credential(d, id), d.ids.ulid(), true);
        cmd.argv.push(...args);
        // A terminal of a host gets no HOME from here, so the command sets the folder of the login.
        if (host) {
          cmd.argv = withVariables(m.platform, cmd.env, cmd.argv);
          cmd.env = {};
        }
        const terminal = await d.terminals.spawnForSignIn({
          ...cmd,
          cwd: scratch.dir,
          ...(host ? {} : searchPath(m)),
          ...target,
        });
        void terminal.exited
          .finally(() => scratch.close())
          .then(async (code) => {
            if (code === 0 && !closed.aborted) await login.refresh(id);
          })
          .catch(() => {});
        return {
          value: { terminalId: idSchema('trm').parse(terminal.id) },
          changeSeq: d.feed.head(),
        };
      } catch (error) {
        await scratch.close();
        throw error;
      }
    },
    async openInstaller(input) {
      const host = canonicalHost(input.hostId),
        m = s.machine(host);
      const prefill = s.definition(input.kind).installCommand[m.platform];
      if (!prefill) throw new KodaError('runtime.no_installer');
      const env = isolatedEnv(m, 'acp', null);
      const cwd = env.HOME ?? env.USERPROFILE;
      if (!cwd) throw new KodaError('terminal.spawn_failed');
      const terminal = await d.terminals.spawnForSignIn({
        argv: [m.shell],
        env: {},
        cwd,
        prefill,
        ...(host ? { hostId: host } : searchPath(m)),
      });
      void terminal.exited
        .then(async () => {
          if (!closed.aborted) await login.detect(input.kind, host);
        })
        .catch(() => {});
      return {
        value: { terminalId: idSchema('trm').parse(terminal.id) },
        changeSeq: d.feed.head(),
      };
    },
  };
}
