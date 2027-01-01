/** The API credential of Jira: one secret that holds the site, the e-mail and the token (R4281). */
const SITE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.atlassian\.net)?$/;

/** `acme`, `acme.atlassian.net` or an address of the site as the one origin that Jira has. */
export function jiraSite(typed: string): string | undefined {
  const text = typed
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/.*$/, '');
  const name = SITE.exec(text)?.[1];
  return name === undefined ? undefined : `https://${name}.atlassian.net`;
}

export const jiraSecret = (site: string, email: string, token: string) =>
  JSON.stringify({ site, email: email.trim(), token: token.trim() });
