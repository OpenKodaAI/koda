import * as z from 'zod';
import type { ProbeEnvironment, ProbeResult, ProbeRunner } from '../processes';
import { KodaError } from '../kernel';

/** The program of the user's own Tailscale: where it is, how it is asked, what a failure means (L24 §5.1). */

/** Why there is no address. Each one has its own sentence and its own next step in Settings. */
export const TAILSCALE_PROBLEMS = [
  'missing',
  /** It is installed, and nothing behind the program answers. */
  'not_running',
  /** The person turned it off. */
  'stopped',
  'starting',
  'signed_out',
  /** An admin of the tailnet has to let this computer in first. */
  'needs_approval',
  /** Older than `serve --bg`. */
  'outdated',
  /** The tailnet has no certificates. `url` is the page that turns them on. */
  'https_disabled',
  /** The user serves something else at every port that Koda would take. */
  'in_use',
  /** Funnel would make the address public. */
  'funnel',
  /** This account may not change Tailscale. */
  'not_allowed',
  'no_answer',
  'failed',
] as const;
export type TailscaleProblem = (typeof TAILSCALE_PROBLEMS)[number];

export const problem = (reason: TailscaleProblem, more: { url?: string } = {}) =>
  new KodaError('remote.tailscale_unavailable', { params: { reason, ...more } });

export function problemOf(error: KodaError): TailscaleProblem | undefined {
  const reason = error.messageRef.params?.['reason'];
  return error.code === 'remote.tailscale_unavailable'
    ? TAILSCALE_PROBLEMS.find((one) => one === reason)
    : undefined;
}

/**
 * The program inside the Mac app is the window and the command line in one. Without one of these it is
 * the window: it says that the app is open already, or opens it, and answers nothing (ADR 0214).
 * `TERM` is for the versions that look only for a terminal.
 */
export const TAILSCALE_ENVIRONMENT: ProbeEnvironment = {
  keep: ['HOME', 'USER', 'LOGNAME', 'TMPDIR'],
  set: { TAILSCALE_BE_CLI: 'true', TERM: 'dumb' },
};

/** Where the installers put the program. An app that the Dock started has a short `PATH`. */
const PLACES: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: [
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
};
const STATUS_MS = 5_000;
const COMMAND_MS = 10_000;
/** Let's Encrypt and the DNS of the tailnet are behind this one. */
const CERTIFICATE_MS = 120_000;
const MAX_BYTES = 4 * 1024 * 1024;

export const TailscaleStatusSchema = z.object({
  Version: z.string().optional(),
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string().max(260) }).nullish(),
  CertDomains: z.array(z.string()).nullish(),
});
export type TailscaleStatus = z.infer<typeof TailscaleStatusSchema>;

const Node = z.object({
  Web: z
    .record(
      z.string(),
      z.object({
        Handlers: z
          .record(z.string(), z.object({ Proxy: z.string().optional() }).nullable())
          .nullish(),
      }),
    )
    .nullish(),
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() }).nullable()).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
/** `ipn.ServeConfig`. `Foreground`: what runs in a terminal of the user now. */
export const ServeConfigSchema = Node.extend({
  Foreground: z.record(z.string(), Node).nullish(),
});
export type ServeConfig = z.infer<typeof ServeConfigSchema>;

/** A link of the coordination server of Tailscale. One of another server is not for a button of ours. */
const LINK = /https:\/\/(?:login|console)\.tailscale\.com\/[\w\-./?=&%]{1,500}(?=\s)/;
export const linkIn = (text: string): string | undefined => LINK.exec(text)?.[0];

/** The shell of a launcher whose program is gone says 126 or 127. */
const absent = ({ notFound, exitCode }: ProbeResult) =>
  notFound || exitCode === 127 || exitCode === 126;

function reasonOf(result: ProbeResult, otherwise: TailscaleProblem): TailscaleProblem {
  if (result.timedOut) return 'no_answer';
  const said = `${result.stderr}\n${result.stdout}`;
  return /\b(?:access|permission) denied\b/i.test(said) ? 'not_allowed' : otherwise;
}
function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    // Nothing that was ever served is `{}` in some versions and `null` in others.
    return schema.parse((JSON.parse(text.trim() || '{}') as unknown) ?? {});
  } catch {
    return undefined;
  }
}

export function createTailscaleCli(deps: { runner: ProbeRunner; platform: NodeJS.Platform }) {
  const { runner, platform } = deps;
  const places = ['tailscale', ...(PLACES[platform] ?? [])];

  return {
    /**
     * Asks each place in turn. One that is there and fails is not the last word: the launcher of an app
     * that was removed can be before the program that works (R5900).
     */
    async status(): Promise<{ program: string; status: TailscaleStatus }> {
      let off: { program: string; status: TailscaleStatus } | undefined;
      let first: TailscaleProblem | undefined;
      for (const program of places) {
        const args = ['status', '--json', '--peers=false'];
        const result = await runner.run(program, args, STATUS_MS, MAX_BYTES);
        if (absent(result)) continue;
        if (result.exitCode !== 0) {
          first ??= reasonOf(result, 'not_running');
          continue;
        }
        const status = parsed(TailscaleStatusSchema, result.stdout);
        if (status?.BackendState === 'Running') return { program, status };
        if (status) off ??= { program, status };
        else first ??= 'failed';
      }
      if (off) return off;
      throw problem(first ?? 'missing');
    },
    async served(program: string): Promise<ServeConfig> {
      const args = ['serve', 'status', '--json'];
      const result = await runner.run(program, args, COMMAND_MS, MAX_BYTES);
      if (result.exitCode !== 0) throw problem(reasonOf(result, 'failed'));
      const config = parsed(ServeConfigSchema, result.stdout);
      if (!config) throw problem('failed');
      return config;
    },
    /**
     * Without certificates the program prints a link and either ends well or waits until the person used
     * it. So the link is the answer, whatever the program does next.
     */
    async serve(program: string, port: number, target: string): Promise<string | undefined> {
      const args = ['serve', '--bg', `--https=${port.toString()}`, '--set-path=/', target];
      const result = await runner.run(
        program,
        args,
        COMMAND_MS,
        MAX_BYTES,
        (text) => linkIn(text) !== undefined,
      );
      const link = linkIn(result.stdout);
      if (link === undefined && result.exitCode !== 0) throw problem(reasonOf(result, 'failed'));
      return link;
    },
    async unserve(program: string, port: number): Promise<void> {
      const args = ['serve', `--https=${port.toString()}`, '--set-path=/', 'off'];
      const result = await runner.run(program, args, COMMAND_MS, MAX_BYTES);
      if (result.exitCode !== 0) throw problem(reasonOf(result, 'failed'));
    },
    /** Has the certificate made now. Only its public half is printed, and nothing keeps it. */
    async certificate(program: string, name: string): Promise<boolean> {
      const args = ['cert', '--cert-file=-', name];
      const { exitCode } = await runner.run(program, args, CERTIFICATE_MS, MAX_BYTES);
      return exitCode === 0;
    },
  };
}
export type TailscaleCli = ReturnType<typeof createTailscaleCli>;
