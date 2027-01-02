import { KodaError, type Logger } from '../kernel';
import type { ProbeRunner } from '../processes';
import type { TailnetFront, TailnetMemory } from './ports';
import { createTailscaleCli, problem } from './tailscale-cli';
import {
  TailnetRecordSchema,
  hostOf,
  isPublic,
  nameIn,
  originOf,
  portFor,
  proxyAt,
  targetOf,
  type TailnetRecord,
} from './tailscale-places';

/** The name of this computer in the tailnet, over the user's own Tailscale (L24 §5.1, ADR 0214). */

export function createTailnet(deps: {
  runner: ProbeRunner;
  platform: NodeJS.Platform;
  memory: TailnetMemory;
  logger: Pick<Logger, 'warn'>;
}): TailnetFront {
  const { memory, logger } = deps;
  const cli = createTailscaleCli(deps);
  /** What this process added. Another process can have added what `memory` names. */
  let added: { name: string; host: string; target: string; program: string } | undefined;
  /** The page that turns the certificates on, for the name that it is for. */
  let page: { name: string; url: string } | undefined;

  function last(): TailnetRecord | undefined {
    const found = TailnetRecordSchema.safeParse(memory.read());
    return found.success ? found.data : undefined;
  }
  const withoutCertificates = (name: string | undefined) =>
    problem('https_disabled', page && page.name === name ? { url: page.url } : {});

  /** Maps the address and looks whether it is there: the program also ends well when it did nothing. */
  async function map(program: string, name: string, target: string): Promise<number> {
    const record = last();
    const port = portFor(await cli.served(program), { name, target, record });
    if (typeof port === 'string') throw problem(port);
    // Before it is made, so that a Core that ends here knows it at its next start.
    memory.write({ name, port, target });
    const url = await cli.serve(program, port, target);
    if (url !== undefined) {
      page = { name, url };
      throw withoutCertificates(name);
    }
    const now = await cli.served(program);
    const host = hostOf(name, port);
    if (proxyAt(now, host) !== target) throw problem('failed');
    if (isPublic(now, host)) throw problem('funnel');
    return port;
  }

  return {
    async up(at) {
      const { program, status } = await cli.status();
      const { name, why } = nameIn(status);
      if (name === undefined) throw problem(why);
      const target = targetOf(at);
      if (why !== undefined) {
        // Only the program can say which page it is. The person may have used it by now.
        await map(program, name, target).catch(() => undefined);
        const again = nameIn((await cli.status()).status);
        if (again.why !== undefined) throw withoutCertificates(name);
      }
      const port = await map(program, name, target);
      added = { name, host: hostOf(name, port), target, program };
      // The first visit would wait for it, up to a minute, on the phone and without a word.
      void cli.certificate(program, name).then(
        (made) => made || logger.warn('remote.tailscale_no_certificate'),
        () => undefined,
      );
      return originOf(name, port);
    },
    async obstacle() {
      try {
        const { name, why } = nameIn((await cli.status()).status);
        if (why === undefined) return undefined;
        return why === 'https_disabled' ? withoutCertificates(name) : problem(why);
      } catch (error) {
        if (error instanceof KodaError) return error;
        throw error;
      }
    },
    async check() {
      if (!added) return true;
      const { name, host, target, program } = added;
      // Whoever turned it on cannot be asked, and a Tailscale that does not answer lets nobody in.
      const now = await cli.served(program).catch(() => undefined);
      if (!now) return true;
      if (isPublic(now, host)) throw problem('funnel');
      if (proxyAt(now, host) !== target) return false;
      // Another account or another name of this computer has another address.
      const found = await cli.status().catch(() => undefined);
      const named = found && nameIn(found.status).name;
      return named === undefined || named === name;
    },
    async down() {
      const record = last();
      const program = added?.program;
      added = undefined;
      if (!record || record.target === null) return;
      const using = program ?? (await cli.status()).program;
      const now = await cli.served(using);
      // The user can have put something else there since.
      if (proxyAt(now, hostOf(record.name, record.port)) === record.target)
        await cli.unserve(using, record.port);
      memory.write({ ...record, target: null });
    },
  };
}
