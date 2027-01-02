import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A `tailscale` that can be started, for the tests. Its answers have the shapes of
 * `ipnstate.Status` and `ipn.ServeConfig` of Tailscale 1.106, and it changes its mappings by the rules
 * of `cmd/tailscale/cli/serve_v2.go` (github.com/tailscale/tailscale, read on 2 January 2027).
 */

export interface ServeHandler {
  Proxy?: string;
  Path?: string;
  Text?: string;
}
export interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean; HTTP?: boolean; TCPForward?: string }>;
  Web?: Record<string, { Handlers: Record<string, ServeHandler> | null }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
}
export interface FakeState {
  /** `ipn.State`. */
  backend: string;
  version: string;
  name: string;
  /** Whether the tailnet has HTTPS certificates. */
  https: boolean;
  /** What the coordination server says to somebody who serves without them. */
  feature: { url: string; wait: boolean };
  /** What a client that never served anything prints, as 1.52 does. */
  nothing: 'null' | '{}';
  serve: ServeConfig;
  /**
   * `app`: the program of the Mac app, which is a window unless its environment says otherwise.
   * `blocks`: never answers, and does not listen to SIGTERM.
   */
  kind: 'cli' | 'app' | 'blocks' | 'no-daemon' | 'read-only' | 'not-admin';
}

export const READY: FakeState = {
  backend: 'Running',
  version: '1.106.6-1-t30c547a20-g232ccd588',
  name: 'desk.tail1234.ts.net',
  https: true,
  feature: { url: 'https://login.tailscale.com/f/serve?node=nTEST1CNTRL', wait: true },
  nothing: '{}',
  serve: {},
  kind: 'cli',
};

const PROGRAM = `
const fs = require('node:fs');
const file = __FILE__;
const asked = __ASKED__;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const line = args.join(' ');
// Two of them can run at the same time, so only a change of the mappings writes the state.
fs.appendFileSync(asked, JSON.stringify({ line, env: Object.keys(process.env) }) + '\\n');
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const out = (text, code = 0) => { fs.writeSync(1, text + '\\n'); process.exit(code); };
const fail = (text) => { fs.writeSync(2, text + '\\n'); process.exit(1); };
const forever = () => { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); };

function asWindow() {
  const word = process.env.TAILSCALE_BE_CLI;
  if (word === 'true' || word === '1') return false;
  return !['SHLVL', 'TERM', 'TERM_PROGRAM', 'PS1'].some((name) => process.env[name]);
}
function main() {
  if (state.kind === 'blocks') return forever();
  if (state.kind === 'app' && asWindow()) {
    fs.writeSync(1, 'Starting Tailscale GUI at /Applications/Tailscale.app with bundleIdentifier = x\\n');
    fail('The Tailscale GUI failed to start: Cannot run Tailscale GUI. Another instance is already running.');
  }
  if (state.kind === 'not-admin')
    fail('Permission denied: the Tailscale CLI is only available to users in the "admin" group.');
  if (state.kind === 'no-daemon')
    fail('failed to connect to local Tailscale service; is Tailscale running?');
  if (args[0] === 'status' && args.includes('--json')) {
    const on = state.backend === 'Running';
    out(JSON.stringify({
      Version: state.version, TUN: true, BackendState: state.backend, AuthURL: '',
      TailscaleIPs: on ? ['100.84.12.9'] : null,
      Self: { ID: 'nTEST', DNSName: on ? state.name + '.' : '', OS: 'macOS', Online: on },
      Health: [], MagicDNSSuffix: on ? 'tail1234.ts.net' : '', CurrentTailnet: null,
      CertDomains: on && state.https ? [state.name] : null, Peer: null, User: null,
    }, null, 2));
  }
  if (line === 'serve status --json')
    out(Object.keys(state.serve).length ? JSON.stringify(state.serve, null, 2) : state.nothing);
  if (args[0] === 'cert') return state.https ? out('-----BEGIN CERTIFICATE-----') : fail('no certs');
  if (args[0] !== 'serve') fail('unknown subcommand');
  if (state.backend !== 'Running') fail('Logged out.');
  const port = (/--https=(\\d+)/.exec(line) || [])[1];
  const mount = (/--set-path=(\\S+)/.exec(line) || [])[1];
  const target = args[args.length - 1];
  const config = state.serve;
  const host = state.name + ':' + port;
  if (target === 'off') {
    const handlers = config.Web && config.Web[host] && config.Web[host].Handlers;
    if (!handlers || !handlers[mount]) fail('error: failed to remove web serve: handler does not exist');
    delete handlers[mount];
    if (Object.keys(handlers).length === 0) {
      delete config.Web[host];
      delete config.TCP[port];
      if (config.AllowFunnel) delete config.AllowFunnel[host];
    }
    for (const key of ['Web', 'TCP', 'AllowFunnel'])
      if (config[key] && Object.keys(config[key]).length === 0) delete config[key];
    save();
    process.exit(0);
  }
  if (!state.https) {
    fs.writeSync(1, '\\nServe is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ' + state.feature.url + '\\n\\n');
    if (!state.feature.wait) process.exit(0);
    return forever();
  }
  if (state.kind === 'read-only') fail('Access denied: serve config denied');
  for (const session of Object.values(config.Foreground || {}))
    if (session.TCP && session.TCP[port]) fail('foreground listener already exists for port ' + port);
  const old = config.TCP && config.TCP[port];
  if (old && !old.HTTPS) fail('want to serve "https", but port ' + port + ' is already serving "tcp"');
  config.TCP = { ...config.TCP, [port]: { HTTPS: true } };
  config.Web = config.Web || {};
  config.Web[host] = config.Web[host] || { Handlers: {} };
  config.Web[host].Handlers[mount] = { Proxy: target };
  save();
  out('Available within your tailnet:\\n\\nhttps://' + state.name + '\\n|-- proxy ' + target);
}
main();
`;

/** Puts the program into a folder of its own. `path` is what a PATH with only it would be. */
export function fakeTailscale(change: Partial<FakeState> = {}) {
  const path = mkdtempSync(join(tmpdir(), 'koda-tailscale-'));
  const file = join(path, 'state.json');
  const asked = join(path, 'asked');
  const program = join(path, 'tailscale');
  const write = (state: FakeState) => writeFileSync(file, JSON.stringify(state));
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as FakeState;
  write({ ...structuredClone(READY), ...change });
  writeFileSync(
    program,
    `#!${process.execPath}\n${PROGRAM.replace('__FILE__', JSON.stringify(file)).replace('__ASKED__', JSON.stringify(asked))}`,
  );
  chmodSync(program, 0o755);
  return {
    path,
    program,
    read,
    /** What was asked, and the names in the environment of each call. */
    asked: () =>
      readFileSync(asked, 'utf8')
        .trim()
        .split('\n')
        .map((text) => JSON.parse(text) as { line: string; env: string[] }),
    set: (next: Partial<FakeState>) => write({ ...read(), ...next }),
    remove: () => rmSync(path, { recursive: true, force: true }),
  };
}

/** What Koda keeps about its mapping, in memory. */
export function memoryOf(kept: unknown = undefined) {
  const memory = {
    kept,
    read: () => memory.kept,
    write: (record: unknown) => void (memory.kept = record),
  };
  return memory;
}

/** The reason that a refusal names, or `none`. */
export const reasonOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'none',
    (error: unknown) =>
      (error as { messageRef?: { params?: { reason?: string } } }).messageRef?.params?.reason ??
      error,
  );
