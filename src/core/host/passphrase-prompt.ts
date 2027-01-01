import type { VaultCliIo } from '../api';

/** The streams a prompt uses (process stdin/stderr in production, fakes in tests). */
export interface PromptStreams {
  input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (raw: boolean) => unknown };
  output: { write(text: string): unknown };
}

/** Reads one line; on a TTY the typed characters are not echoed (L03 §5.1, L01 §5.13). */
function readLine(streams: PromptStreams, prompt: string): Promise<string> {
  const { input, output } = streams;
  output.write(prompt);
  const raw = input.isTTY === true && typeof input.setRawMode === 'function';
  if (raw) input.setRawMode?.(true);
  input.resume();
  return new Promise((resolve, reject) => {
    let text = '';
    const finish = (error?: Error) => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      if (raw) input.setRawMode?.(false);
      input.pause();
      output.write('\n');
      if (error) reject(error);
      else resolve(text);
    };
    const onData = (chunk: Buffer | string) => {
      for (const char of chunk.toString()) {
        if (char === '\u0003') return finish(new Error('cancelled'));
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u007f' || char === '\b') text = text.slice(0, -1);
        else text += char;
      }
    };
    const onEnd = () => finish();
    input.on('data', onData);
    input.on('end', onEnd);
  });
}

/**
 * The vault CLI's passphrase reader. The prompt is a message key (`vault.cli.passphrase_new`,
 * `vault.cli.passphrase_current`): the Core and its CLI carry no prose (L00 §4.5).
 */
export function passphrasePrompt(streams: PromptStreams): VaultCliIo {
  return {
    readPassphrase: (purpose) => readLine(streams, `vault.cli.passphrase_${purpose}: `),
  };
}
