import type { IntegrationAuthMethod, IntegrationEntry } from './integration-catalogue';
import { KODA_OAUTH_REDIRECTS } from './oauth';

/**
 * What a person does at the service to get a credential (L16 §5.1.1): each step has the page itself
 * and not a manual. The texts are in the `setup` block of the renderer's `integrations` namespace.
 * Every address was looked up on 2027-01-02; the sources are in
 * `docs/research/integrations/setup-pages.md`.
 */
export interface SetupStep {
  /** Key in `integrations.setup`. */
  text: string;
  /** `{apiKey}` stands for what the person typed in the field of that name. */
  page?: string;
  /** What the page asks for and Koda knows. */
  copy?: readonly string[];
}
export type SetupEntry = Pick<IntegrationEntry, 'id' | 'scopes'>;

/**
 * A step as it is written here. Koda listens on one of three ports, so an app whose service matches
 * the address needs all three (`redirects`). `redirect` is for a form that takes one address.
 * `scopes` is everything that the entry can ask for, also the access that a person turns on later.
 */
interface Draft extends Omit<SetupStep, 'copy'> {
  copy?: readonly string[] | 'redirects' | 'redirect' | 'scopes';
}

/**
 * Google makes the project, switches the APIs on and hands out the ID and the secret on one page,
 * and an app made there needs no review. The link is the one that Google's guide to its MCP servers
 * gives, unchanged: what each parameter does is not documented.
 */
const google = [
  {
    text: 'googleApp',
    page: 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true',
  },
] as const;
const youtubeApi = {
  text: 'youtubeApi',
  page: 'https://console.cloud.google.com/apis/enableflow?apiid=youtube',
} as const;

/** What GitHub needs for everything in the catalogue. The person picks the repositories. */
const github = new URLSearchParams({
  name: 'Koda',
  description: 'Koda on this computer',
  contents: 'write',
  pull_requests: 'write',
  issues: 'write',
  actions: 'write',
});
const gitlab = new URLSearchParams({ name: 'Koda', scopes: 'api,read_user' });

type Method = `${string}:${IntegrationAuthMethod['type']}`;

const steps: Readonly<Partial<Record<Method, readonly Draft[]>>> = {
  'github:token': [
    {
      text: 'githubToken',
      page: `https://github.com/settings/personal-access-tokens/new?${github.toString()}`,
    },
  ],
  'gitlab:token': [
    {
      text: 'gitlabToken',
      page: `https://gitlab.com/-/user_settings/personal_access_tokens?${gitlab.toString()}`,
    },
  ],
  'github:device': [{ text: 'githubApp', page: 'https://github.com/settings/applications/new' }],
  'gitlab:device': [
    {
      text: 'gitlabApp',
      page: 'https://gitlab.com/-/user_settings/applications',
      copy: 'scopes',
    },
  ],
  'discord:token': [
    {
      text: 'discordApp',
      page: 'https://discord.com/developers/applications?new_application=true',
    },
    { text: 'discordToken', page: 'https://discord.com/developers/applications/select/bot' },
  ],
  'telegram:token': [{ text: 'telegramToken', page: 'https://t.me/BotFather?text=%2Fnewbot' }],
  'linear:token': [{ text: 'linearToken', page: 'https://linear.app/settings/account/security' }],
  'sentry:token': [
    {
      text: 'sentryToken',
      page: 'https://sentry.io/settings/account/api/auth-tokens/new-token/',
    },
  ],
  'vercel:token': [{ text: 'token', page: 'https://vercel.com/account/settings/tokens' }],
  'stripe:token': [
    { text: 'stripeToken', page: 'https://dashboard.stripe.com/apikeys/create?name=Koda' },
  ],
  'supabase:token': [{ text: 'token', page: 'https://supabase.com/dashboard/account/tokens' }],
  'cloudflare:token': [{ text: 'token', page: 'https://dash.cloudflare.com/profile/api-tokens' }],
  'hugging-face:token': [
    {
      text: 'huggingFaceToken',
      page: 'https://huggingface.co/settings/tokens/new?preset=read-only&displayName=Koda',
    },
  ],
  'airtable:token': [{ text: 'airtableToken', page: 'https://airtable.com/create/tokens' }],
  'bitbucket:token': [
    {
      text: 'bitbucketToken',
      page: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    },
  ],
  // The form of both is inside the workspace or the account, so no address leads to it.
  'bitbucket:byo-oauth': [
    { text: 'bitbucketApp', copy: 'redirect' },
    { text: 'bitbucketPermissions' },
  ],
  'pagerduty:byo-oauth': [
    { text: 'pagerdutyApp', copy: 'scopes' },
    { text: 'pagerdutyRedirects', copy: 'redirects' },
  ],
  'pagerduty:token': [{ text: 'pagerdutyToken', page: 'https://app.pagerduty.com/' }],
  'gmail:byo-oauth': google,
  'google-calendar:byo-oauth': google,
  'google-drive:byo-oauth': google,
  'youtube:byo-oauth': [...google, youtubeApi],
  'youtube:token': [
    youtubeApi,
    { text: 'youtubeKey', page: 'https://console.cloud.google.com/apis/credentials' },
  ],
  'dropbox:byo-oauth': [
    {
      text: 'dropboxApp',
      page: 'https://www.dropbox.com/developers/apps/create',
    },
    { text: 'dropboxRedirects', copy: 'redirects' },
    { text: 'dropboxScopes', copy: 'scopes' },
  ],
  'zoom:client-credentials': [
    { text: 'zoomApp', page: 'https://marketplace.zoom.us/develop/create' },
  ],
  'zoom:byo-oauth': [
    { text: 'zoomOauth', page: 'https://marketplace.zoom.us/develop/create', copy: 'redirect' },
    { text: 'zoomScopes', copy: 'scopes' },
  ],
  'asana:byo-oauth': [
    { text: 'asanaApp', page: 'https://app.asana.com/0/my-apps', copy: 'redirects' },
  ],
  'hubspot:byo-oauth': [
    { text: 'hubspotApp', page: 'https://app.hubspot.com/l/mcp-auth-apps/', copy: 'redirects' },
  ],
  'trello:authorize-token': [
    { text: 'trelloKey', page: 'https://trello.com/apps/admin' },
    {
      text: 'trelloToken',
      page: 'https://trello.com/1/authorize?expiration=never&name=Koda&scope=read&response_type=token&key={apiKey}',
    },
  ],
  'shopify:client-credentials': [
    { text: 'shopifyApp', page: 'https://dev.shopify.com/dashboard/' },
  ],
  'whatsapp:token': [
    { text: 'whatsappApp', page: 'https://developers.facebook.com/apps/creation/' },
    { text: 'whatsappIds', page: 'https://developers.facebook.com/apps' },
    { text: 'whatsappToken', page: 'https://business.facebook.com/settings/system-users' },
  ],
  // A program of the community: the add-on and the server of the catalogue are of one version.
  'blender:none': [
    {
      text: 'blenderAddon',
      copy: ['uvx mcp-for-blender@2.7.1 install-addon'],
      page: 'https://docs.astral.sh/uv/getting-started/installation/',
    },
    { text: 'blenderEnable' },
  ],
  'zapier:secret-url': [{ text: 'zapierUrl', page: 'https://mcp.zapier.com/' }],
  'microsoft:byo-oauth': [
    {
      text: 'microsoftApp',
      page: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade/quickStartType~/null/isMSAApp~/false',
      // Microsoft ignores the port of `localhost`, so one address stands for the three.
      copy: ['http://localhost/oauth/callback'],
    },
  ],
};

/** An app of one's own, with an ID and a secret to copy, is more work than one token. */
const last: ReadonlySet<string> = new Set<Method>([
  'github:device',
  'gitlab:device',
  'slack:byo-oauth',
  'bitbucket:byo-oauth',
  'pagerduty:byo-oauth',
  'zoom:byo-oauth',
]);

const googleClient = '\\d+-[0-9a-z]+\\.apps\\.googleusercontent\\.com';
const googleSecret = 'GOCSPX-[\\w-]{20,60}';
/**
 * How each service writes a credential. Loose on purpose: it says which field a copied text belongs
 * to, and never refuses what a person typed.
 */
const shapes: Readonly<Partial<Record<`${Method}:${string}`, string>>> = {
  'github:token:token': '(?:github_pat_|ghp_)\\w{36,250}',
  'gitlab:token:token': 'glpat-[\\w.-]{20,300}',
  'slack:token:token': 'xoxp-[A-Za-z0-9-]{20,300}',
  'discord:token:token': '[\\w-]{23,28}\\.[\\w-]{6}\\.[\\w-]{27,45}',
  'telegram:token:token': '\\d{8,12}:[\\w-]{35}',
  'linear:token:token': 'lin_api_[0-9A-Za-z]{32,64}',
  'sentry:token:token': 'sntryu_[0-9a-f]{64}',
  'vercel:token:token': 'vcp_\\w{20,200}',
  'stripe:token:token': 'rk_(?:live|test)_\\w{10,250}',
  'supabase:token:token': 'sbp_\\w{40,200}',
  'cloudflare:token:token': 'cf[ua]t_\\w{40,100}',
  'hugging-face:token:token': 'hf_[0-9A-Za-z]{30,60}',
  'airtable:token:token': 'pat[0-9A-Za-z]{14}\\.[0-9a-f]{64}',
  'bitbucket:token:token': 'ATATT3[\\w=-]{100,400}',
  'pagerduty:token:token': 'u\\+[\\w+-]{18}',
  'youtube:token:token': 'AIza[\\w-]{35}',
  'gmail:byo-oauth:clientId': googleClient,
  'google-calendar:byo-oauth:clientId': googleClient,
  'google-drive:byo-oauth:clientId': googleClient,
  'youtube:byo-oauth:clientId': googleClient,
  'gmail:byo-oauth:clientSecret': googleSecret,
  'google-calendar:byo-oauth:clientSecret': googleSecret,
  'google-drive:byo-oauth:clientSecret': googleSecret,
  'youtube:byo-oauth:clientSecret': googleSecret,
  'microsoft:byo-oauth:clientId': '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',
  'dropbox:byo-oauth:clientId': '[a-z0-9]{15}',
  'zapier:secret-url:url': 'https://mcp\\.zapier\\.com/\\S*(?:token=|/s/)\\S{10,400}',
};

/** Slack makes the app from a manifest, so the scopes and the addresses are filled in already. */
function slackSteps(auth: IntegrationAuthMethod): readonly SetupStep[] | undefined {
  if (!('manifest' in auth) || !auth.manifest) return;
  const query = new URLSearchParams({ new_app: '1', manifest_json: auth.manifest });
  const page = `https://api.slack.com/apps?${query.toString()}`;
  return [{ text: auth.type === 'token' ? 'slackToken' : 'slackApp', page }];
}

/** The addresses the browser comes back to, in the spelling that the service accepts. */
function redirectsOf(auth: IntegrationAuthMethod): readonly string[] {
  const host = 'redirectHost' in auth ? auth.redirectHost : undefined;
  return host
    ? KODA_OAUTH_REDIRECTS.map((uri) => uri.replace('127.0.0.1', host))
    : KODA_OAUTH_REDIRECTS;
}
function scopesOf({ scopes }: SetupEntry, auth: IntegrationAuthMethod) {
  const signIn = 'scopes' in auth ? (auth.scopes ?? []) : [];
  return [...new Set([...signIn, ...scopes.flatMap(({ oauthScopes }) => oauthScopes ?? [])])];
}

export function setupSteps(
  row: SetupEntry,
  auth: IntegrationAuthMethod,
): readonly SetupStep[] | undefined {
  // With an app or a key of Koda's own, or of whoever built it, there is none to make.
  if ('clientId' in auth && auth.clientId) return;
  if (auth.type === 'authorize-token' && auth.keyOwner === 'koda') return;
  if (row.id === 'slack') return slackSteps(auth);
  return steps[`${row.id}:${auth.type}`]?.map(({ copy, ...step }) => {
    if (!copy) return step;
    if (typeof copy === 'object') return { ...step, copy };
    if (copy === 'scopes') return { ...step, copy: scopesOf(row, auth) };
    return { ...step, copy: redirectsOf(auth).slice(0, copy === 'redirect' ? 1 : undefined) };
  });
}
export const moreWork = (id: string, type: IntegrationAuthMethod['type']) =>
  last.has(`${id}:${type}`);
export const credentialShape = (id: string, type: IntegrationAuthMethod['type'], field: string) =>
  shapes[`${id}:${type}:${field}`];
