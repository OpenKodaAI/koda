import type { Duplex } from 'node:stream';
import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import type { HostLink } from '../ports';
import type { HostRecord } from '../record';
import { readConfig, readKnownHosts, type KnownKey } from '../ssh-config';
import { agentPaths, UserAgent } from './agents';
import { carrierOf } from './built-in';
import type { Carrier } from './carrier';
import { openConnection, type ShownKey } from './connection';
import { LinkFailure } from './failure';
import { defaultKeyFiles, openKeys, publicHalves, requireKey } from './keys';
import type { AskPerson, Credentials } from './login';
import { openSystem, systemTarget, type SystemClient } from './system';
import type { SystemTarget } from './system/options';
import { fileOf, resolveTarget, type Hop, type Target } from './target';
import { DIAL_MS, startProxyCommand, within, type Dialer, type ProxyRunner } from './transport';
import { judgeKey, knownKinds, type CheckedKey } from './trust';

/** One attempt to reach a host: the way there, its key, the login (L24b §5.1–§5.3). */

export interface AttemptDeps {
  clock: Clock;
  home: string;
  /** The user of this computer, for a host without a user of its own. */
  localUser: string;
  env(): Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  dialer: Dialer;
  proxy: ProxyRunner;
  /** The user's own `ssh`, for hosts that a person set to it. Absent where Koda cannot run it. */
  system?: Pick<SystemClient, 'terminal'> & { tmp: string };
  /** Throws `secret.not_found`, and one of `UNREAD` when the vault cannot give it. */
  secret(ref: string): string;
}

const LOGINS: ReadonlySet<string> = new Set([
  'CertificateFile',
  'GSSAPIAuthentication',
  'HostbasedAuthentication',
  'PKCS11Provider',
  'SecurityKeyProvider',
]);

/** Koda has the secret, and nobody can read it now. */
const UNREAD: ReadonlySet<string> = new Set([
  'vault.locked',
  'vault.unavailable',
  'vault.unreadable',
]);

export type Stage = 'resolve' | 'proxy' | 'tcp' | 'jump' | 'hostkey' | 'auth';

export interface Plan {
  host: HostRecord;
  target: Target;
  known: readonly KnownKey[];
  /** Set for a host that the user's own `ssh` reaches. */
  system?: SystemTarget;
}

export interface AttemptRequest {
  signal: AbortSignal;
  /** Only while a person looks at the screen. */
  ask?: AskPerson | undefined;
  /** The link to the host in front of this one. */
  through(hops: readonly Hop[] | undefined, signal: AbortSignal): Promise<HostLink>;
  onStage?(stage: Stage): void;
  /** The key that the server showed, before anything follows from it. */
  onKey?(key: CheckedKey): void;
}

export function createAttempts(deps: AttemptDeps) {
  const { clock, home } = deps;

  const context = () => ({ home, localUser: deps.localUser, env: deps.env() });

  /** Reads the user's file. It may change between two attempts. */
  async function target(host: HostRecord): Promise<Target> {
    try {
      const items = host.alias === null ? [] : await readConfig(home);
      return resolveTarget(host, items, context());
    } catch (error) {
      if (!(error instanceof KodaError) || error instanceof LinkFailure) throw error;
      // Another attempt reads the same file, so this waits for a person.
      throw new LinkFailure('needs-user', error.code, { params: error.messageRef.params ?? {} });
    }
  }

  /** The user's `ssh` finds the way by itself. Koda has to know the name of the key (§5.3). */
  async function systemPlan(host: HostRecord): Promise<Plan> {
    if (!deps.system || host.jumpHostId !== null)
      throw new LinkFailure('needs-user', 'host.mode_unavailable');
    const system = await systemTarget(host, { runner: deps.proxy, home });
    const { address, port, username, keyAlias: alias } = system;
    const known = { name: address, port, ...(alias === undefined ? {} : { alias }) };
    const items = host.alias === null ? [] : await readConfig(home);
    const file = fileOf(host, items, context());
    const { keys } = await readKnownHosts(home, file?.knownHostsFiles, known);
    return { host, target: { address, port, username, known }, known: keys, system };
  }

  async function plan(host: HostRecord): Promise<Plan> {
    if (host.transport === 'system-ssh') return systemPlan(host);
    const to = await target(host);
    const { keys } = await readKnownHosts(home, to.file?.knownHostsFiles, to.known);
    return { host, target: to, known: keys };
  }

  async function transport({ host, target }: Plan, request: AttemptRequest): Promise<Duplex> {
    const { signal, onStage } = request;
    const to = { host: target.address, port: target.port };
    if (host.jumpHostId !== null || target.hops) {
      onStage?.('jump');
      const link = await request.through(target.hops, signal);
      return within(clock, DIAL_MS.connect, signal, (inner) => link.dial(to, inner));
    }
    if (target.proxy) {
      const { command, confirmed } = target.proxy;
      onStage?.('proxy');
      if (!confirmed)
        throw new LinkFailure('needs-user', 'host.proxy_command_unconfirmed', {
          reason: 'proxy-command',
        });
      return within(clock, DIAL_MS.proxy, signal, () => startProxyCommand(command, deps.proxy));
    }
    onStage?.('resolve');
    await within(clock, DIAL_MS.resolve, signal, () => deps.dialer.resolve(to.host));
    onStage?.('tcp');
    return within(clock, DIAL_MS.connect, signal, (inner) => deps.dialer.connect(to, inner));
  }

  function secret(ref: string | null): string | undefined {
    if (ref === null) return undefined;
    try {
      return deps.secret(ref);
    } catch (error) {
      if (!(error instanceof KodaError)) throw error;
      if (error.code === 'secret.not_found') return undefined;
      // Another try finds the same. A person unlocks the vault or stores the secret again.
      if (UNREAD.has(error.code))
        throw new LinkFailure('needs-user', 'host.secret_missing', {
          ...{ reason: 'secret', detail: error.code },
        });
      throw error;
    }
  }

  function agentOf({ target }: Plan, only?: readonly Buffer[]): UserAgent | undefined {
    const paths = agentPaths(target.file?.identityAgent, deps.env(), deps.platform);
    return paths.length > 0 ? new UserAgent(paths, only, deps.proxy) : undefined;
  }

  async function credentials(plan: Plan, agent: UserAgent | undefined): Promise<Credentials> {
    const { host, target } = plan;
    const { username, file } = target;
    switch (host.auth) {
      case 'key': {
        if (host.keyPath === null)
          throw new LinkFailure('needs-user', 'host.secret_missing', { reason: 'secret' });
        return { username, keys: [await requireKey(host.keyPath, secret(host.passphraseSecret))] };
      }
      case 'password': {
        const password = secret(host.passwordSecret);
        if (password === undefined)
          throw new LinkFailure('needs-user', 'host.secret_missing', { reason: 'secret' });
        return { username, keys: [], password };
      }
      case 'agent': {
        const files = file?.identityFiles.length ? file.identityFiles : defaultKeyFiles(home);
        return { username, keys: await openKeys(files), ...(agent ? { agent } : {}) };
      }
    }
  }

  async function connectSystem(
    { host, known }: Plan,
    target: SystemTarget,
    request: AttemptRequest,
    check: (key: ShownKey) => LinkFailure | undefined,
  ): Promise<Carrier> {
    const { ask, signal, onStage } = request;
    if (!deps.system) throw new LinkFailure('needs-user', 'host.mode_unavailable');
    const { tmp, terminal } = deps.system;
    onStage?.('tcp');
    const refs = { passphrase: host.passphraseSecret, password: host.passwordSecret };
    return openSystem(
      {
        ...{ host, target, ask, signal },
        knownKinds: knownKinds(host.hostKey, known),
        secret: (kind) => secret(refs[kind]),
        check(key) {
          onStage?.('hostkey');
          return check(key);
        },
        onStage: () => onStage?.('auth'),
      },
      { clock, tmp, client: { ...deps.proxy, terminal } },
    );
  }

  async function connect(
    plan: Plan,
    request: AttemptRequest,
    check: (key: ShownKey) => LinkFailure | undefined,
  ): Promise<Carrier> {
    const { host, target, known } = plan;
    if (plan.system) return connectSystem(plan, plan.system, request, check);
    const only =
      host.auth === 'agent' && target.file?.identitiesOnly
        ? await publicHalves(target.file.identityFiles)
        : undefined;
    const agent = agentOf(plan, only);
    const alive = target.file?.serverAliveSeconds;
    const stream = await transport(plan, request);
    request.onStage?.('hostkey');
    /** A login of the user's file that this client does not have (AC 61). */
    const lacks = target.file?.unsupported.find((name) => LOGINS.has(name));
    const connection = await openConnection(
      {
        transport: stream,
        username: target.username,
        agent,
        knownKinds: knownKinds(host.hostKey, known),
        check,
        credentials: () => credentials(plan, agent),
        ask: request.ask,
        ...(alive ? { keepaliveMs: alive * 1_000 } : {}),
        signal: request.signal,
        onStage: () => request.onStage?.('auth'),
      },
      clock,
    ).catch((error: unknown) => {
      if (lacks === undefined || !(error instanceof LinkFailure)) throw error;
      if (error.event !== 'auth-rejected' && error.code !== 'host.secret_missing') throw error;
      const params = { directive: lacks };
      throw new LinkFailure('needs-user', 'host.ssh_config_unsupported', { params });
    });
    return carrierOf(connection);
  }

  return {
    /** Whether Koda can use the user's own `ssh` here. */
    system: deps.system !== undefined,
    /** What the words of the user's file are expanded with. */
    context,
    target,
    plan,
    open: (plan: Plan, request: AttemptRequest) =>
      connect(plan, request, (key) => {
        const check = judgeKey(plan.host.hostKey, plan.known, key);
        request.onKey?.({ ...key, check });
        if (check.verdict === 'match') return undefined;
        return check.verdict === 'unknown'
          ? new LinkFailure('key-unknown', 'host.untrusted_key')
          : new LinkFailure('key-mismatch', 'host.key_mismatch');
      }),
    /** One more connection to a host whose key and login are known to be good. */
    again: (plan: Plan, key: ShownKey, request: Pick<AttemptRequest, 'signal' | 'through'>) =>
      connect(plan, request, (shown) =>
        shown.blob.equals(key.blob)
          ? undefined
          : new LinkFailure('key-mismatch', 'host.key_mismatch'),
      ),
  };
}

export type Attempts = ReturnType<typeof createAttempts>;
