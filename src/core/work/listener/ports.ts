/** The webhook listener (L18 §4.3, §5.5): what it needs, and what other areas add to it. */

/** One request of the loopback server. Its body is read only when a check asks for it. */
export interface HookRequest {
  method: string;
  /** The request target, query included. */
  path: string;
  /** Names in lower case. */
  headers: Readonly<Record<string, string | undefined>>;
  /** The raw bytes, or null once they pass `limit`. */
  read(limit: number): Promise<Uint8Array | null>;
}

export interface HookResponse {
  status: number;
  headers?: Readonly<Record<string, string>>;
  body?: string;
}

export interface LoopbackServer {
  port: number;
  /** Posts to this server's own address, and nowhere else (R4112). Gives the status. */
  post(path: string, headers: Readonly<Record<string, string>>, body: string): Promise<number>;
  close(): Promise<void>;
}

/** Binds 127.0.0.1. Null when the port is taken. */
export type ListenLoopback = (
  port: number,
  handle: (request: HookRequest) => Promise<HookResponse>,
  limits: { headerBytes: number; requestMs: number; connections: number },
) => Promise<LoopbackServer | null>;

/** Answers `<prefix><token>`. The token is one path segment and has not been looked up. */
export type HookRoute = (token: string, request: HookRequest) => Promise<HookResponse>;

export interface ListenerAddress {
  /** Without a closing slash. */
  base: string;
  reachability: 'local' | 'tunnel' | 'relay';
}

export interface ListenerSettings {
  /** `automations.webhookPort`. Null: nothing listens here. */
  port(): number | null;
  /** `automations.webhookBaseUrl`, null when the user gave none. */
  baseUrl(): string | null;
  /** The address of this Core at its relay (L24 §5.8.1), null while webhooks do not come that way. */
  relayBase?(): string | null;
}

/** One HTTP server for every incoming webhook, off until something needs it. */
export interface ListenerRoutes {
  /** `/hooks/` for automations and `/events/` for subscriptions. `needed` turns the server on. */
  add(
    prefix: '/hooks/' | '/events/',
    route: HookRoute,
    needed: () => boolean,
    more?: {
      /** Answers a GET. Without it, and for every GET it does not expect, the answer is 404. */
      ask?: HookRoute;
      /** The ones that would be answered now. A relay hears of them (L24 §5.8.1). */
      tokens?: () => readonly string[];
    },
  ): void;
  /** A token came or went. The relay knows it when this returns, before the vendor does. */
  announce(): void;
  /** Opens, moves or closes the server after a change of settings or of what is needed. */
  sync(): Promise<void>;
  address(): ListenerAddress;
  /** 503 while no server is open. */
  post(path: string, headers: Readonly<Record<string, string>>, body: string): Promise<number>;
  close(): Promise<void>;
}

/** The same routes for requests that a relay brings. No socket is between them. */
export interface RelayedRoutes {
  /** `hooks/<token>` and `events/<token>`. */
  paths(): string[];
  onAnnounced(listener: () => void): () => void;
  /** Every check of §4.3 runs here too. The result is the status. */
  receive(request: {
    path: string;
    headers: Readonly<Record<string, string>>;
    body: Uint8Array;
  }): Promise<number>;
}
