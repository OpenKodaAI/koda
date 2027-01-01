import { KodaError } from '../../kernel';

/** What a site answered to a link that Koda follows, and whether that is a file (L23 §5.1, R5221). */
export interface Answer {
  url: string;
  status: number;
  headers: readonly { name: string; value: string }[];
  /** No answer came. */
  broken: boolean;
}

/** What a browser shows as a page when nobody says that it is a file. */
const PAGE = /^\s*(?:text\/html|application\/xhtml\+xml)\b/i;
const STAYS = 'The link did not change the tab.';

const failed = (detail: string) =>
  new KodaError('browser.download_failed', { detail: `${detail} ${STAYS}` });
const headerOf = ({ headers }: Answer, name: string) =>
  headers.find((header) => header.name.toLowerCase() === name)?.value;

/** The next address of a chain of redirects. */
export function leadsOn(answer: Answer): string | null {
  const to = headerOf(answer, 'location');
  if (answer.broken || answer.status < 300 || answer.status >= 400 || to === undefined) return null;
  return URL.parse(to, answer.url)?.href ?? null;
}

/** The headers with which the answer arrives as a file. Throws for one that is no file. */
export function fileAnswer(answer: Answer, sameSite: boolean): { name: string; value: string }[] {
  const { status, headers } = answer;
  if (answer.broken) throw failed('The site did not answer. No file was saved.');
  if (status < 200 || status >= 300 || status === 204 || status === 205)
    throw failed(`The site answered with status ${String(status)} and gave no file.`);
  const says = headerOf(answer, 'content-disposition') ?? '';
  const attached = /^\s*attachment\b/i.test(says);
  if (!attached && !sameSite && PAGE.test(headerOf(answer, 'content-type') ?? 'text/html'))
    throw failed(
      'The link leads to a page and not to a file. Nothing was saved. Use browser_open or browser_click to open it.',
    );
  return [
    ...headers.filter(({ name }) => name.toLowerCase() !== 'content-disposition'),
    {
      name: 'content-disposition',
      value: attached ? says : says.replace(/^[^;]*/, 'attachment'),
    },
  ];
}
