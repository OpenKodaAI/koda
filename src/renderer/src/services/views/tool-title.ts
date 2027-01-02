const MCP = /^mcp__(.+?)__(.+)$/;
const words = (name: string) => name.replaceAll(/[_-]+/g, ' ').trim() || name;

/**
 * A tool as a person reads it (L08 §9.2): `mcp__koda__agent_create` is `koda · agent create`. The
 * rules for the own tools of a CLI start with `cli:` and its kind, which are no part of the name.
 */
export function toolTitle(name: string): string {
  const own = name.replace(/^cli:[a-z-]+:/, '');
  const [, server, tool] = MCP.exec(own) ?? [];
  return server && tool ? `${words(server)} · ${words(tool)}` : own;
}
