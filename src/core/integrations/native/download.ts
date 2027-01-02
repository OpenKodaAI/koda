import type { NativeDeps } from './ports';
import { denied, invalid } from './auth';
import { read, fileLimit } from './request';

const signed = (url: URL) =>
  url.pathname.endsWith('/_layouts/15/download.aspx') && url.searchParams.has('tempauth');
/** A file of SharePoint, or of the OneDrive that a company gives: it stays at its own address. */
const ofCompany = (url: URL, web: URL) =>
  web.origin === url.origin && /^[a-z0-9-]+\.sharepoint\.com$/.test(url.host) && signed(url);
/** A file of a personal OneDrive has its page at one address and its bytes at another. */
const ofPerson = (url: URL, web: URL) =>
  ['onedrive.live.com', '1drv.ms'].includes(web.host) &&
  (/^[a-z0-9-]+\.files\.1drv\.com$/.test(url.host) ||
    (url.host === 'my.microsoftpersonalcontent.com' && signed(url)));

export async function download(
  deps: NativeDeps,
  signal: AbortSignal,
  id: string,
  raw: string,
  webUrl?: string,
) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash)
    return denied();
  if (id === 'microsoft') {
    const web = webUrl && URL.parse(webUrl);
    if (!web || !(ofCompany(url, web) || ofPerson(url, web))) return denied();
  } else if (
    id !== 'zoom' ||
    !/^(?:[a-z0-9-]+\.)?zoom\.us$/.test(url.host) ||
    !/^\/{1,2}rec\/meeting\/transcript\/download\/[a-zA-Z0-9_.~-]+$/.test(url.pathname)
  )
    return denied();
  signal.throwIfAborted();
  const request = new Request(url, { signal, redirect: 'manual', credentials: 'omit' });
  const response = await deps.transport.send(request, {
    kind: 'integration',
    origins: [url.origin],
  });
  if (response.redirected || response.status !== 200) {
    await response.body?.cancel();
    return response.redirected || response.status < 400 ? denied() : invalid();
  }
  return read(response, fileLimit);
}
