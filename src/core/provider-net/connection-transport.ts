/** Only Core adapters construct a destination policy. Never accept it over RPC. */
export type ConnectionPolicy =
  | { kind: 'mcp-oauth'; serverOrigin?: string | undefined; allowedOrigins: readonly string[] }
  | { kind: 'mcp'; origin: string }
  | {
      kind: 'integration';
      configuredOrigin?: string | undefined;
      origins: readonly string[];
      manualForgeRedirect?: true;
    }
  | { kind: 'registry' }
  | { kind: 'runtime'; origins: readonly string[]; maxBytes: number };

const unsent = new WeakSet<Error>();
/** Marks a failure that happened before any byte of the request could leave this machine. */
export function markUnsent<E extends Error>(error: E): E {
  unsent.add(error);
  return error;
}
/** A connection reset has the same code as a refused one. Only this mark proves that nothing left. */
export const neverSent = (error: unknown) => error instanceof Error && unsent.has(error);

export interface ConnectionTransport {
  /** Guard a new physical request, without implicit redirect, cookie jar or automatic replay. */
  send(request: Request, policy: ConnectionPolicy): Promise<Response>;
}

export type OAuthPolicy = Extract<ConnectionPolicy, { kind: 'mcp-oauth' }>;
export interface OAuthTransport extends ConnectionTransport {
  checkOAuth(url: string, policy: OAuthPolicy, signal?: AbortSignal): Promise<void>;
}

export interface OAuthCallback {
  uri: string;
  ephemeral: boolean;
  callback: Promise<URLSearchParams | null>;
  close(): void;
}
export type OAuthListener = (input: {
  state: string;
  ephemeral: boolean;
  signal: AbortSignal;
  /** The name in the redirect, for a vendor that refuses `127.0.0.1`. The socket stays on that address. */
  host?: 'localhost' | undefined;
}) => Promise<OAuthCallback>;
