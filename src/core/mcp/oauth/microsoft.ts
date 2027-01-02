import { endpoint } from './discovery';

const origin = 'https://graph.microsoft.com';

/**
 * Microsoft Graph as the resource of a grant (L16 §5.1.1). The sign-in of Microsoft takes the
 * resource from the scopes and refuses the parameter of RFC 8707 (AADSTS901002). A Graph token can
 * be a JWT, but its form belongs to Microsoft and a client must not check it.
 */
export const isGraph = (resource: string) => endpoint(resource).origin === origin;

/** The `resource` of a request to the authorization server, where it takes one. */
export const indicator = (resource: string) => (isGraph(resource) ? {} : { resource });

/** Microsoft can name a granted permission with the address of Graph in front of it. */
export const permissions = (scope: string) =>
  scope
    .split(/\s+/)
    .map((name) => (name.startsWith(origin + '/') ? name.slice(origin.length + 1) : name))
    .filter(Boolean)
    .join(' ');
