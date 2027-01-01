/**
 * Signs of a step that only a person can do (L23 §5.8): a CAPTCHA, a passkey, a sign-in of another
 * site. The words come from a page, so they are only good for a hint to the model. The model then
 * asks with `browser_take_over`, and the person decides.
 */
const SIGNS =
  /captcha|not a robot|n[ãa]o sou (?:um )?rob[ôo]|verify (?:that )?you are human|passkey|chave de acesso|security key|chave de seguran[çc]a/i;
const SIGN_IN_HOSTS =
  /^(?:accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|[\w-]+\.okta\.com|[\w-]+\.auth0\.com)$/;

export function needsPerson(snapshot: string, url: string): string {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // A page without a host is no sign-in.
  }
  return SIGNS.test(snapshot) || SIGN_IN_HOSTS.test(host)
    ? '[Koda: this page may need the person. If you cannot go on, call browser_take_over. Never try to solve a CAPTCHA.]'
    : '';
}
