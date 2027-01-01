import { isKodaError, KodaError } from '../../kernel';

/** The engine of L06 turns it into the hold `computer-busy`. No tool result shows it (R4498). */
export const browserBusy = () => new KodaError('computer.busy');
export const browserCrashed = () => new KodaError('browser.crashed');
export const documentBlocked = (host: string) =>
  new KodaError('browser.url_blocked', { params: { host } });

/** Why a page did not load, for the model. Never the text of the browser: it holds addresses. */
export type PageFailure =
  | 'aborted'
  | 'certificate'
  | 'connection'
  | 'dns'
  | 'download'
  | 'launch'
  | 'preferences'
  /** A policy of this computer gives the browser another proxy than that of Koda (R5224). */
  | 'proxy'
  | 'timeout'
  | 'unknown';

export const pageFailed = (reason: PageFailure) =>
  new KodaError('browser.page_failed', { params: { reason } });

const NETWORK: readonly [RegExp, PageFailure][] = [
  [/net::ERR_NAME_|net::ERR_DNS_/, 'dns'],
  [/net::ERR_CERT_|net::ERR_SSL_|net::ERR_BAD_SSL/, 'certificate'],
  [/net::ERR_ABORTED|Download is starting/, 'download'],
  [/net::ERR_TIMED_OUT|net::ERR_CONNECTION_TIMED_OUT/, 'timeout'],
  [/net::ERR_/, 'connection'],
];

/** The library gives plain errors with addresses and page text in them. Only the kind leaves. */
export function navigationError(error: unknown): KodaError {
  if (isKodaError(error)) return error;
  if (!(error instanceof Error)) return pageFailed('unknown');
  if (error.name === 'TimeoutError') return pageFailed('timeout');
  return pageFailed(NETWORK.find(([pattern]) => pattern.test(error.message))?.[1] ?? 'unknown');
}
