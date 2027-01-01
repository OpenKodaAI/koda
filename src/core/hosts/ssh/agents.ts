import ssh2 from 'ssh2';
import type { IdentityCallback, ParsedKey, SignCallback, SigningRequestOptions } from 'ssh2';
import { Pageant } from './pageant';
import type { ProxyRunner } from './transport';

/** The agent that holds the user's keys (L24b §5.2). Koda asks it to sign, and never for a key. */

const OPENSSH_PIPE = '\\\\.\\pipe\\openssh-ssh-agent';

/** Where the agents of this computer are, in the order they are asked. */
export function agentPaths(
  identityAgent: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string[] {
  if (identityAgent === 'none') return [];
  if (identityAgent !== undefined) return [identityAgent];
  const socket = env['SSH_AUTH_SOCK'];
  if (socket) return [socket];
  return platform === 'win32' ? [OPENSSH_PIPE, 'pageant'] : [];
}

function agentAt(path: string, runner: ProxyRunner | undefined): ssh2.BaseAgent {
  if (path !== 'pageant') return ssh2.createAgent(path);
  if (!runner) throw new Error('no agent');
  return new Pageant(runner);
}

/**
 * The first agent that answers. With `only`, it offers no other key than these: `IdentitiesOnly`
 * exists because a server counts each offer as an attempt.
 */
export class UserAgent extends ssh2.BaseAgent<ParsedKey> {
  /** Keys that were offered. A rejection means something only after one. */
  offered = 0;
  #used: ssh2.BaseAgent | undefined;

  constructor(
    private readonly paths: readonly string[],
    private readonly only?: readonly Buffer[],
    /** Starts the program that asks Pageant. */
    private readonly runner?: ProxyRunner,
  ) {
    super();
  }

  getIdentities(done: IdentityCallback<ParsedKey>): void {
    const next = (at: number): void => {
      const path = this.paths[at];
      if (path === undefined) return void done(undefined, []);
      let agent: ssh2.BaseAgent;
      try {
        agent = agentAt(path, this.runner);
      } catch {
        return next(at + 1);
      }
      agent.getIdentities((error, keys) => {
        if (error || !keys) return next(at + 1);
        this.#used = agent;
        const found = (keys as readonly ParsedKey[]).filter(
          (key) => !this.only || this.only.some((blob) => blob.equals(key.getPublicSSH())),
        );
        this.offered = found.length;
        done(undefined, found);
      });
    };
    next(0);
  }

  sign(
    key: ParsedKey,
    data: Buffer,
    options: SigningRequestOptions | SignCallback,
    done?: SignCallback,
  ): void {
    const reply = typeof options === 'function' ? options : done;
    const settings = typeof options === 'function' ? {} : options;
    if (this.#used && reply) this.#used.sign(key, data, settings, reply);
    else reply?.(new Error('no agent'));
  }

  /** For the calls of `agent_forwarding` (L24b §5.2), also on a host with another login. */
  override getStream(done: Parameters<NonNullable<ssh2.BaseAgent['getStream']>>[0]): void {
    const next = (at: number): void => {
      const path = this.paths[at];
      if (path === undefined) return void done(new Error('no agent'));
      let agent: ssh2.BaseAgent;
      try {
        agent = agentAt(path, this.runner);
      } catch {
        return next(at + 1);
      }
      if (!agent.getStream) return next(at + 1);
      agent.getStream((error, stream) => (error ? next(at + 1) : done(undefined, stream)));
    };
    next(0);
  }
}
