import { unpackedPath } from '../../kernel';

/**
 * The ripgrep binary Koda ships (`@vscode/ripgrep`, from its optional platform package), so
 * that nothing depends on `rg` being on the user's PATH (L09 §5.10: the sandbox library scans
 * deny paths with it on Linux). Inside a packaged app the binary sits in `app.asar.unpacked`
 * (`asarUnpack`); a child process cannot execute from inside the archive, so the path is mapped.
 * `null` when the package or its platform binary is not installed.
 */
export async function resolveBundledRipgrep(): Promise<string | null> {
  try {
    const mod = (await import('@vscode/ripgrep')) as { rgPath?: unknown };
    return typeof mod.rgPath === 'string' ? unpackedPath(mod.rgPath) : null;
  } catch {
    return null;
  }
}
