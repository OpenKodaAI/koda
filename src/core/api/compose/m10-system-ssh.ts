import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { OpenTerminal } from '../../hosts';
import { createNodePtyBridge, type PtyBridge } from '../../terminals';
import type { Kernel } from './types';

/**
 * What the user's own `ssh` needs beside a process (L24b §5.2). On Windows it cannot share one
 * connection between commands, so a host cannot be set to it there (R4867).
 */
export function systemSsh(k: Kernel, platform: NodeJS.Platform, env: () => Record<string, string>) {
  if (platform === 'win32') return {};
  let own: PtyBridge | undefined;
  const terminal: OpenTerminal = async ({ cols, rows, ...command }) => {
    const pty =
      k.ports.pty ?? (own ??= createNodePtyBridge(k.clock, env(), undefined, k.ports.disclaim));
    const child = await pty.spawn({
      ...command,
      ...{ owner: 'terminal', runId: null, stepId: null, sandboxed: false, stdin: 'pipe' },
      pty: { cols, rows, term: command.env['TERM'] ?? 'xterm-256color' },
    });
    // The terminal takes text, and a write may end inside a letter.
    const text = new StringDecoder('utf8');
    return {
      output: child.output,
      exited: child.exited.finally(() => child.pty?.dispose?.()),
      write: (data) => child.write(Buffer.from(text.write(Buffer.from(data)))),
      resize: (width, height) => child.pty?.resize({ cols: width, rows: height }),
      kill: () => child.kill(),
    };
  };
  return { system: { terminal, tmp: tmpdir() }, close: () => own?.close() };
}
