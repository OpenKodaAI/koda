/** One text for PowerShell, which also reads curly quotes as quotes. */
const quoted = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

/**
 * A command that sets these variables itself, because the terminal of a host takes none that names a
 * folder or an account of a computer. Nothing in here is secret: they are the folders of a login.
 */
export function withVariables(
  platform: string,
  env: Readonly<Record<string, string>>,
  argv: readonly [string, ...string[]],
): [string, ...string[]] {
  const own = Object.entries(env);
  if (own.length === 0) return [...argv];
  if (platform !== 'win32')
    return ['/usr/bin/env', ...own.map(([name, value]) => `${name}=${value}`), ...argv];
  // Windows has no program like `env`. PowerShell is on every host that Koda reaches there.
  const script = [
    ...own.map(([name, value]) => `$env:${name}=${quoted(value)}`),
    `& ${argv.map(quoted).join(' ')}`,
    'exit $LASTEXITCODE',
  ].join('\n');
  const code = Buffer.from(script, 'utf16le').toString('base64');
  return ['powershell.exe', '-NoLogo', '-NoProfile', '-EncodedCommand', code];
}
