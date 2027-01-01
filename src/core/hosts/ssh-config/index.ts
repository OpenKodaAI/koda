/** The user's OpenSSH client files, read and never written (L24b §5.2, §5.3). */
export { readConfig, readTextFile, CONFIG_LIMITS, type ConfigItem } from './files';
export { lookupKnownHosts, readKnownHosts, type KnownHosts, type KnownKey } from './known-hosts';
export {
  aliasNames,
  expandTokens,
  parseHop,
  resolveAlias,
  type AliasConfig,
  type ResolveContext,
} from './resolve';
