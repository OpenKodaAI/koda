import * as z from 'zod';

const id = z.string().trim().min(1).max(512);
const client = z.strictObject({ clientId: id });
/**
 * The apps that whoever builds or runs Koda registered with a vendor (L16 §5.3.1, ADR 0218). A
 * client id is public. Google also issues a secret with the id of a desktop app, asks for it in the
 * token exchange, and says itself that such an app cannot keep it secret.
 */
export const OAuthClientsSchema = z.strictObject({
  version: z.literal(1),
  clients: z.strictObject({
    google: client.extend({ clientSecret: id }).optional(),
    microsoft: client.optional(),
    dropbox: client.optional(),
    zoom: client.optional(),
    github: client.optional(),
    gitlab: client.optional(),
    vercel: client.optional(),
    pagerduty: client.optional(),
  }),
});
export type OAuthClients = z.infer<typeof OAuthClientsSchema>;
type Vendor = keyof OAuthClients['clients'];

/** One app at Google serves four entries. Every other entry has the name of its vendor. */
const vendors: ReadonlyMap<string, Vendor> = new Map([
  ['gmail', 'google'],
  ['google-calendar', 'google'],
  ['google-drive', 'google'],
  ['youtube', 'google'],
  ['microsoft', 'microsoft'],
  ['dropbox', 'dropbox'],
  ['zoom', 'zoom'],
  ['github', 'github'],
  ['gitlab', 'gitlab'],
  ['vercel', 'vercel'],
  ['pagerduty', 'pagerduty'],
]);

export function suppliedClient(clients: OAuthClients['clients'], integrationId: string) {
  const vendor = vendors.get(integrationId);
  return vendor && clients[vendor];
}

/** The secret that belongs to a supplied id, for the one vendor that gives a desktop app one. */
export function suppliedSecret({ google }: OAuthClients['clients'], clientId: string) {
  return google?.clientId === clientId ? google.clientSecret : undefined;
}
