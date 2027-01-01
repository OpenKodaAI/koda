/**
 * Package U's `request_secret` (L08 §5.10, L03 §5.4): agent-origin Secure Forms (opened and bound
 * by `core/secrets`, the only writer of the vault tables) for one origin and the requesting agent;
 * the run receives refs only.
 */
export { originOfHost, requestSecretTool } from './request-secret';
