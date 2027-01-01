import type { Duplex } from 'node:stream';
import type { TestKey } from './keys';

export interface FakeSshAccount {
  password?: string;
  /** Public key lines that may sign in. */
  keys?: readonly string[];
  /** Answers of a keyboard-interactive round, in the order of `prompts`. */
  interactive?: { prompts: readonly string[]; answers: readonly string[] };
  /** The first method that fits is not enough: the interactive round has to follow. */
  secondFactor?: boolean;
}

export interface ExecRequest {
  command: string;
  user: string;
  env: Readonly<Record<string, string>>;
  pty: boolean;
  /** Reads standard input and writes standard output. */
  stream: Duplex;
  stderr: { write(chunk: string | Buffer): void };
  exit(code: number | null, signal?: string): void;
  /** Settles when the client closed the channel or the connection ended. */
  closed: Promise<void>;
}

/** Answers a command instead of the shell. `false` leaves it to the next one, then to the shell. */
export type ExecHandler = (request: ExecRequest) => boolean;

export interface FakeSshOptions {
  users: Readonly<Record<string, FakeSshAccount>>;
  /** One Ed25519 key when it is left out. */
  hostKeys?: readonly TestKey[];
  /** The software part of the first line, `OpenSSH_9.6` by default. */
  ident?: string;
  /** Text shown before the sign-in. */
  banner?: string;
  /** The home folder of every user. A new temporary one when it is left out. */
  home?: string;
  /**
   * The shell that runs a command, `/bin/sh` by default. Its login is not emulated. On Windows,
   * which has none, the server only says which system it is.
   */
  shell?: string;
  /** Added to the small environment of each command. */
  env?: Readonly<Record<string, string>>;
  /** Names of `AcceptEnv`. Other variables are refused, as OpenSSH does. */
  acceptEnv?: readonly string[];
  handlers?: readonly ExecHandler[];
  /** Turns the file transfer subsystem off. */
  sftp?: boolean;
  /** `MaxSessions`: sessions that may be open on one connection, 10 by default. */
  maxSessions?: number;
  /** `MaxAuthTries`: the server ends the connection at this many failures, 6 by default. */
  maxAuthTries?: number;
  /** `AllowTcpForwarding` and `AllowStreamLocalForwarding`. */
  forwarding?: boolean | { streamLocal?: boolean; tcp?: boolean };
  /**
   * Where a forwarded connection really goes. A name of a second host leads to that fake host, and
   * nothing leads out of this computer.
   */
  route?(host: string, port: number): { host: string; port: number } | undefined;
}

export interface AuthAttempt {
  user: string;
  method: string;
  /** Fingerprint of the key that was offered. */
  key?: string;
  /** False while the client only asks whether the key would do. */
  signed?: boolean;
  accepted: boolean;
}

/** What the server saw, in order. */
export interface FakeSshLog {
  auth: AuthAttempt[];
  commands: { user: string; command: string; pty: boolean; env: Record<string, string> }[];
  /** Requests by their protocol name, such as `auth-agent-req@openssh.com` and `sftp`. */
  requests: string[];
  forwards: { host: string; port: number }[];
}
