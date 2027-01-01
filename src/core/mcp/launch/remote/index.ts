import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import { KodaError } from '../../../kernel';
import { batchArguments } from '../../../processes';
import type { SecretRedactor } from '../../../secrets';
import { failed } from '../package-pin';
import { containerInvocation, imageReference, pullImage } from '../packages';
import type { HostLaunch } from '../ports';
import { sensitive } from '../privacy';
import type { Pins } from '../records';
import { invalid } from '../review';
import { hostPackages, hostRuntime, type HostPackageDeps } from './packages';
import type { McpHostMachine } from './ports';

/**
 * Stdio MCP servers of an SSH host without a Core (L15 §5.15). The review and each start are those
 * of this computer, with the files, the interpreters and the containers of the host.
 */

export interface HostLaunchDeps extends HostPackageDeps {
  redactor: SecretRedactor;
  /** Connects the host when it is away. Rejects with the code that says why it is not there. */
  machine(hostId: string, signal: AbortSignal): Promise<McpHostMachine>;
}

type Args = NonNullable<McpServerDraft['args']>;

export function createHostLaunch(d: HostLaunchDeps): HostLaunch {
  const install = hostPackages(d);

  async function where(m: McpHostMachine, name: string, signal: AbortSignal) {
    if (name.startsWith('-') || name.includes('\0')) invalid();
    const found = await m.steps.where(name, signal);
    const command = found && (await m.realpath(found.command));
    if (!found || !command || !(await m.isFile(command))) invalid();
    return { command, before: found.before };
  }
  async function engine(m: McpHostMachine, signal: AbortSignal) {
    const command = await m.steps.engine(signal);
    if (!command) throw new KodaError('mcp.runtime_missing', { params: { tool: 'docker' } });
    return command;
  }
  /** The program and each file among its arguments, by their bytes (L24b §5.34). */
  async function binaryPins(
    m: McpHostMachine,
    command: string,
    args: Args,
    cwd: string,
    signal: AbortSignal,
  ): Promise<Pins> {
    const files: Pins['files'] = [];
    for (const arg of args) {
      if (typeof arg !== 'string' || !arg) continue;
      const path = await m.realpath(m.path.resolve(cwd, arg));
      if (!path || !(await m.isFile(path))) continue;
      files.push({ path, sha256: await m.sha256(path, signal) });
    }
    return { integrity: await m.sha256(command, signal), files };
  }
  function checkSandbox(m: McpHostMachine, sandbox?: boolean) {
    const reason = sandbox ? m.noSandbox() : null;
    if (reason) throw new KodaError('mcp.sandbox_unavailable', { params: { reason } });
  }
  const dataOf = (m: McpHostMachine, id: string) => m.path.join(m.root, 'data', id);

  return {
    async review(draft, id, signal, prior) {
      const m = await d.machine(draft.hostId ?? invalid(), signal);
      const launch = draft.launch ?? invalid();
      const args = draft.args ?? [];
      checkSandbox(m, draft.sandbox);
      let { cwd } = draft;
      if (cwd !== undefined) {
        if (!m.path.isAbsolute(cwd)) invalid();
        cwd = (await m.realpath(cwd)) ?? invalid();
      }
      const at = cwd === undefined ? {} : { cwd };
      if (launch.kind === 'binary') {
        const { command, before } = await where(m, launch.command, signal);
        const all = [...before, ...args];
        const pins = await binaryPins(m, command, all, cwd ?? dataOf(m, id), signal);
        if ([command, ...pins.files.map(({ path }) => path)].some((p) => sensitive(p, d.redactor)))
          invalid();
        return { launch: { kind: 'binary', command }, before, ...at, pins };
      }
      if (prior && JSON.stringify(launch) === JSON.stringify(prior.launch))
        return { launch, ...at, pins: prior.pins };
      if (launch.kind === 'oci') {
        const reference = imageReference(launch);
        const command = await engine(m, signal);
        const image = await pullImage(launch, reference, (words) =>
          m.steps.image(command, words, signal),
        );
        return { launch: image, ...at, pins: { files: [], integrity: image.digest } };
      }
      const preview = await install(m, launch, id, signal, Boolean(draft.runInstallScripts));
      const { integrity, lockHash, lockedDependencies } = preview;
      return {
        ...{ launch: preview.launch, ...at, preview },
        pins: { files: [], integrity, lockHash, lockedDependencies },
      };
    },
    async install(hostId, ...use) {
      return install(await d.machine(hostId, use[2]), ...use);
    },
    async start({ id, config: c, pins }, { args, env }, installed, signal) {
      const m = await d.machine(c.hostId ?? invalid(), signal);
      const launch = c.launch ?? invalid();
      checkSandbox(m, c.sandbox);
      const data = dataOf(m, id);
      const temp = m.path.join(m.root, 'tmp', id);
      await m.steps.remove(temp, signal);
      await m.steps.own([data, temp], signal);
      const read = [data, temp];
      const cwd = c.cwd ?? data;
      const run = { command: '', args };
      if (launch.kind === 'binary') {
        const plain = c.args.map((arg, i) => (c.secretArgs.includes(i) ? { secret: true } : arg));
        // Somebody may have removed the program. That is a change too.
        const now = await binaryPins(m, launch.command, plain as Args, cwd, signal).catch(
          (error: unknown) => {
            if (error instanceof KodaError) throw error;
            return null;
          },
        );
        if (
          now?.integrity !== pins.integrity ||
          JSON.stringify(now?.files) !== JSON.stringify(pins.files)
        )
          throw new KodaError('mcp.consent_required');
        run.command = launch.command;
        // The host writes the line for its batch file. A line break cannot be in one (L15 §5.1).
        if (m.path.sep !== '/' && /\.(?:cmd|bat)$/i.test(run.command))
          if (!batchArguments(run.command, args)) invalid();
        read.push(launch.command, ...pins.files.map(({ path }) => path));
      } else if (launch.kind === 'oci') {
        run.command = await engine(m, signal);
        run.args = containerInvocation(launch, Object.keys(env), c.sandboxHosts ?? [], args, data);
      } else {
        const pkg = installed ?? failed();
        read.push(pkg.path, m.path.join(m.root, 'runtime/python'));
        run.command = pkg.bin;
        if (launch.kind === 'npm') {
          run.command = (await hostRuntime(m, 'node', signal)).command;
          run.args = [pkg.bin, ...args];
          read.push(m.path.dirname(run.command));
        }
      }
      return m.spawn(
        {
          ...{ id, ...run, cwd },
          env: { ...env, TMPDIR: temp, TEMP: temp, TMP: temp },
          ...(c.sandbox
            ? { confined: { read, write: [data, temp], hosts: c.sandboxHosts ?? [] } }
            : {}),
        },
        signal,
      );
    },
  };
}
export type { HostServer, HostSteps, McpHostMachine } from './ports';
export { posixSteps, type RunScript } from './posix';
export { windowsSteps, type WindowsServerHost } from './windows';
