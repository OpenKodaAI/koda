import type { Client } from './request';
import { root } from './graph-shape';

/**
 * Ids that stay when a message moves to another folder, text instead of HTML, and every time in UTC.
 * Graph applies the header only to the request that carries it.
 */
export const preferences = {
  Prefer: 'IdType="ImmutableId", outlook.body-content-type="text", outlook.timezone="UTC"',
};
type Call = Parameters<Client['json']>[1];
/** A request to the mailbox or calendar of the person who signed in. */
export async function outlook(c: Client, path: string, call?: Call) {
  const headers = { ...call?.headers, ...preferences };
  return (await c.json(root + '/me' + path, { ...call, headers })).data;
}
