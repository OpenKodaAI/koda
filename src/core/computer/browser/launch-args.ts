import type { BrowserType } from 'playwright-core';
import type { BrowserListener } from '../../egress-proxy';
import { DISCLAIM_RUN } from '../../processes';

export type LaunchOptions = NonNullable<Parameters<BrowserType['launchPersistentContext']>[1]>;

/**
 * No UDP leaves the browser (L23 §5.1, edge4#17). A browser on a host gets the same list (§5.11).
 * Chromium 159 ignores the `force` form, which is here for an older Chrome or Edge.
 */
export const NO_UDP_ARGS = [
  '--disable-quic',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
] as const;

export const VIEWPORT = { width: 1280, height: 800 } as const;

/** One line without control characters, short enough for a title bar (R4454). */
export function windowName(agentName: string | null): string {
  const name = (agentName ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
    .slice(0, 60);
  return name ? `[Koda · ${name}]` : '[Koda]';
}

/** The library puts its own arguments first, so `koda-disclaim` reads the program from its name. */
export function browserProgram(
  executablePath: string,
  env: Record<string, string>,
  disclaim: string | undefined,
): Required<Pick<LaunchOptions, 'executablePath' | 'env'>> {
  return disclaim === undefined
    ? { executablePath, env }
    : { executablePath: disclaim, env: { ...env, [DISCLAIM_RUN]: executablePath } };
}

export function launchOptions(input: {
  executablePath: string;
  headless: boolean;
  listener: Pick<BrowserListener, 'port' | 'username' | 'password'>;
  downloadsPath: string;
  agentName: string | null;
  env: Record<string, string>;
  /** Tests only. A container without user namespaces cannot start the sandbox of Chromium. */
  sandbox?: boolean;
  /** `koda-disclaim` of a host with macOS (§5.11). */
  disclaim?: string | undefined;
}): LaunchOptions {
  const { listener } = input;
  return {
    ...browserProgram(input.executablePath, input.env, input.disclaim),
    headless: input.headless,
    chromiumSandbox: input.sandbox ?? true,
    args: [
      ...NO_UDP_ARGS,
      ...(input.headless ? [] : [`--window-name=${windowName(input.agentName)}`]),
    ],
    proxy: {
      server: `http://127.0.0.1:${listener.port}`,
      // Without this entry Chromium goes to loopback past the proxy.
      bypass: '<-loopback>',
      username: listener.username,
      password: listener.password,
    },
    serviceWorkers: 'block',
    acceptDownloads: true,
    downloadsPath: input.downloadsPath,
    viewport: VIEWPORT,
    // The Core ends the browser. The library must not take the signals of the process.
    handleSIGHUP: false,
    handleSIGINT: false,
    handleSIGTERM: false,
  };
}
