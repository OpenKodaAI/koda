import { isKodaError, KodaError, type KodaErrorCode } from '../../kernel';
import { pageFailed } from '../browser/errors';

/**
 * What the model can do about an error of a page or of the screen. The pipeline gives it the code and
 * the detail. No text of the page and no text of the library is in it: both can hold an address, a
 * value or an instruction.
 */
const NOTHING = 'Nothing was done.';
const ADVICE: Partial<Record<KodaErrorCode, string>> = {
  'browser.crashed': 'The browser closed by itself. Call browser_open to start it again.',
  'browser.stale_ref': `This ref is not from the last snapshot of this page. ${NOTHING} Call browser_snapshot and use a ref of it.`,
  'browser.too_many_pages': 'Four tabs are open. Close one with browser_tabs first.',
  'browser.filled_page_copy':
    'This page holds a value of the vault. Nothing can be copied from it until it closes or shows another site.',
  'browser.credential_origin_mismatch':
    'The secret does not belong to the site of this field. Nothing was filled. Do not try another field.',
  'browser.download_failed': 'No file came. Check that the ref starts a download.',
  'browser.profile_locked':
    'Another program has the browser profile. Ask the person to close that browser.',
  'computer.capture_timeout': `No picture could be made in time. ${NOTHING} Try once more.`,
  'computer.disabled': 'Browser or computer use is off in the settings. Do not try again.',
  'computer.ended': 'The session is over. Browser tools open a new one with browser_open.',
  'computer.install_failed': 'The browser could not be installed. Tell the person.',
  'computer.out_of_bounds': 'The coordinate is outside the last screenshot. Take a new one.',
  'computer.paused': `The person used the computer, or its screens changed. ${NOTHING} Take a new screenshot before you go on.`,
  'computer.secret_not_on_host': `This secret does not go to this machine, or nobody could be asked. ${NOTHING} Hand the page to the person with browser_take_over, so that they sign in.`,
  'computer.self_target': `Koda never acts on its own windows. ${NOTHING}`,
  'computer.taken_over': 'The person has the page now. Wait for them.',
  'computer.target_elevated': 'The window belongs to a program with more rights. Ask the person.',
  'computer.unattended_denied':
    'Nobody is at this computer, so the screen cannot be used in this run.',
  'computer.unsupported': 'This computer or this key cannot do that.',
  'guardrail.denied': `What was allowed before does not cover this any more. ${NOTHING} Call again to ask the person.`,
};

const REASONS: Readonly<Record<string, string>> = {
  aborted: 'The page is closed or no page is open. Call browser_open.',
  certificate: 'The certificate of the site is not valid.',
  connection: 'The site did not answer.',
  dns: 'There is no site with this name.',
  launch: 'The browser did not start as it should. Try once more, then tell the person.',
  proxy:
    'A policy of this computer sends the browser through another proxy, so Koda does not use it. Tell the person. Do not try again.',
  download: 'The address is a file. Use browser_download on a link to it.',
  timeout:
    'It did not happen in time. The element can be hidden, disabled or covered. Take a new snapshot.',
};

/**
 * `done` is what the tool did before the error. "Nothing was done" is only right without it, and a
 * model that reads it would do that part again.
 */
export function explained(error: unknown, done = ''): KodaError {
  const known = isKodaError(error) ? error : pageError(error);
  if (known.detail && done === '') return known;
  const { params } = known.messageRef;
  const reason = typeof params?.['reason'] === 'string' ? params['reason'] : '';
  const host = typeof params?.['host'] === 'string' ? params['host'] : null;
  let detail = known.detail ?? ADVICE[known.code];
  if (!known.detail && known.code === 'browser.page_failed')
    detail = REASONS[reason] ?? 'The page did not do it. Take a new snapshot.';
  if (!known.detail && known.code === 'browser.url_blocked')
    detail = host
      ? `Koda does not let the browser reach ${host}. The person can allow it in the settings.`
      : 'Only http and https pages can be opened.';
  if (done !== '')
    detail = [done, after(known) ?? detail?.replace(NOTHING, '').replace(/ {2,}/g, ' ').trim()]
      .filter(Boolean)
      .join(' ');
  if (!detail) return known;
  return new KodaError(known.code, { detail, ...(params ? { params } : {}) });
}

const after = ({ code, detail }: KodaError) =>
  code === 'browser.stale_ref' && !detail
    ? 'Then the element or its page changed. Take a new snapshot before you go on.'
    : undefined;

/** An error of the library in the middle of an action. Only its kind leaves. */
export function pageError(error: unknown): KodaError {
  if (isKodaError(error)) return error;
  const name = error instanceof Error ? error.name : '';
  const text = error instanceof Error ? error.message : '';
  if (name === 'TimeoutError') return pageFailed('timeout');
  if (/has been closed|Target closed|crashed/i.test(text)) return pageFailed('aborted');
  if (/not attached|detached|context was destroyed|Cannot find context|frame was/i.test(text))
    return new KodaError('browser.stale_ref');
  return pageFailed('unknown');
}
