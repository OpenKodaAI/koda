import type { McpConfig, McpLaunch } from './entities/mcp';

export function mcpEditBase(config: McpConfig, transport?: McpConfig['transport']): McpConfig {
  if (!transport || transport === config.transport) return config;
  // A different transport has its own endpoint, credentials and trust decisions.
  const { name, scope, callTimeoutMs, idleStopMs, concurrency } = config;
  return {
    name,
    scope,
    transport,
    callTimeoutMs,
    idleStopMs,
    concurrency,
    args: [],
    headers: [],
    env: [],
    secretArgs: [],
    secretUrl: false,
  };
}

export function missingMcpValues(config: McpConfig) {
  return Boolean(
    config.missingArgs?.length ||
    config.missingUrl ||
    config.env.some((e) => !e.set) ||
    config.headers.some((h) => !h.set),
  );
}

export function mcpLaunchLabel(launch: McpLaunch) {
  if (launch.kind === 'binary') return launch.command;
  const version = launch.version ?? 'latest';
  if (launch.kind === 'oci') {
    const ref = launch.digest ? launch.digest.slice(0, 'sha256:'.length + 12) : version;
    return 'docker ' + launch.name + '@' + ref;
  }
  const bin = launch.bin ?? launch.name.split('/').at(-1) ?? launch.name;
  const selector =
    launch.kind === 'npm'
      ? 'npm:' + launch.name + '@' + version
      : 'uvx ' + launch.name + '==' + version;
  return selector + ' · ' + bin;
}
