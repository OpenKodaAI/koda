import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import type { SecretRedactor } from '../../secrets';
import { invalid } from './review';
export function endpointUrl(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.hash ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    invalid();
  return url;
}
export function sensitive(value: string, redactor: SecretRedactor) {
  return (
    redactor.containsSecret(value) ||
    /\/\/[^/?#\s]+@|(?:^|[?&-])(?:api[-_]?key|token|secret|password|key)=/i.test(value)
  );
}
export function privateUrl(url: URL, redactor: SecretRedactor) {
  return Boolean(
    url.username ||
    url.password ||
    sensitive(url.href, redactor) ||
    sensitive(decodeURIComponent(url.pathname), redactor) ||
    [...url.searchParams].some(
      ([key, v]) => sensitive(v, redactor) || sensitive('?' + key + '=' + v, redactor),
    ),
  );
}
export function privateArg(
  args: NonNullable<McpServerDraft['args']>,
  i: number,
  redactor: SecretRedactor,
) {
  const value = args[i];
  if (
    typeof value !== 'string' ||
    sensitive(value, redactor) ||
    /^--(?:api[-_]?key|password|token|secret)$/i.test(String(args[i - 1]))
  )
    return true;
  const url = URL.parse(value);
  return Boolean(url && privateUrl(url, redactor));
}
