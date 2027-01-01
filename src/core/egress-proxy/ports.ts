import type { Duplex } from 'node:stream';

/**
 * Ports of the egress proxy module (L09 §5.11). Frozen at the M3 contract freeze as the name and
 * the methods below; P adds methods but does not rename or remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

export interface EgressListener {
  port: number;
  /** Credentials embedded in the command's proxy variables; never logged (rule 6). */
  proxyUrl: string;
  /** Whether any connection was made (L08 shell taint, L09 §5.11). */
  connected(): boolean;
  close(): Promise<void>;
  /** P: hosts refused for this process group, in first-seen order (`blocked_hosts`, §5.11). */
  blockedHosts(): readonly string[];
}

export interface EgressProxy {
  /** One listener per process group, scoped to a run or a consented MCP server. */
  open(input: { runId: string; agentId: string; stepId?: string }): Promise<EgressListener>;
  openMcp(input: { serverId: string; hosts: readonly string[] }): Promise<EgressListener>;
  /** P: the loopback port every listener shares (started on first use). */
  port(): Promise<number>;
  /** P: stops the server and refuses every listener. */
  close(): Promise<void>;
}

/**
 * L23 §5.1: the listener of one browser context. A browser takes no credentials in an address, so
 * it has a port of its own and gives the name and the password when it is asked for them.
 */
export interface BrowserListener {
  port: number;
  username: string;
  password: string;
  /**
   * An address that this listener alone can answer, once and without the network (R5224). A browser
   * that gets `answer` from it uses this listener. Another proxy knows neither.
   */
  proof(): { url: string; answer: string; asked(): boolean };
  /** The last refused host, for `browser.url_blocked`. */
  onBlocked(listener: (blocked: { host: string; port: number }) => void): () => void;
  close(): Promise<void>;
}

/** A port of 127.0.0.1 that leads to another computer, and stands in for the address of a page. */
export interface LentPort {
  readonly port: number;
  /** Asked at the last moment. After its end the number can belong to any program here. */
  live(): boolean;
}
export type PrivateReach = boolean | LentPort;

/** M9: another way in for the same server. Names are resolved here and checked by address. */
export interface BrowserEgress {
  openBrowser(input: {
    contextId: string;
    /**
     * Whether an address of this computer or of the local network may be reached. The owner says yes
     * only when each run with a page in the context may reach it (R4497). A port of Koda itself
     * is refused after a yes. A lent port is dialled in place of the address (L23 §5.11).
     */
    allowPrivate(target: {
      host: string;
      address: string;
      port: number;
    }): PrivateReach | Promise<PrivateReach>;
  }): Promise<BrowserListener>;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** M9: names and connections of a browser. The proxy checks the address between the two. */
export interface BrowserDialer {
  /** Every address of the name, in the order of the system. */
  resolve(host: string): Promise<readonly string[]>;
  /** `address` is a literal, so nothing resolves a second time. */
  connect(address: string, port: number): Promise<Duplex>;
}

export interface BrowserEgressEvents {
  /** The stored `egress.blocked` with `context: 'browser'` (L09 §5.11). */
  blocked(payload: { host: string; contextId: string; reason: 'ssrf' | 'killed' }): void;
}

/** Why a connection is refused (the `egress.blocked` reasons of L09 §3.4). */
export type EgressBlockReason = 'not_allowed' | 'write_on_fetch_only' | 'killed';

/**
 * G (L09 §5.11): the run's host lists — the default list, repo remotes, `egress_hosts` entries,
 * MAC-valid `host` rules, `fetch-only` only for tainted or unattended runs, run grants from an
 * answered `egress` approval, the kill switch. Synchronous: it reads G's in-memory state.
 */
export interface EgressPolicy {
  killEngaged?(): boolean;
  decide(input: {
    runId: string;
    agentId: string;
    host: string;
    port: number;
  }):
    | { allow: true }
    | { allow: false; reason: EgressBlockReason; hostClass: 'fetch-only' | 'write-capable' };
}

/** A (L09 §5.8): raises the `egress` approval "Allow network access to <host>". */
export interface EgressApprovals {
  raise(input: {
    runId: string;
    agentId: string;
    stepId: string | null;
    host: string;
    hostClass: 'fetch-only' | 'write-capable';
  }): void;
}

/** The stored `egress.blocked` event (L09 §3.4; host only, never a path or query). */
export interface EgressEvents {
  blocked(payload: {
    host: string;
    runId: string;
    agentId: string;
    reason: EgressBlockReason;
  }): void;
}

/** Opens the upstream TCP connection of an allowed request (the real one is `net.connect`). */
export interface EgressDialer {
  connect(host: string, port: number): Promise<Duplex>;
}

/** 128 random bits per listener token (never a counter or a clock value). */
export type TokenSource = () => string;
