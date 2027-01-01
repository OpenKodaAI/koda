import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { passphrasePrompt } from './passphrase-prompt';

describe('vault CLI passphrase prompt (L03 §5.1)', () => {
  it('reads a line without echoing it, with a message-key prompt', async () => {
    const input = new PassThrough();
    let shown = '';
    let raw: boolean[] = [];
    const tty = Object.assign(input, {
      isTTY: true,
      setRawMode: (on: boolean) => (raw = [...raw, on]),
    });
    const io = passphrasePrompt({ input: tty, output: { write: (t: string) => (shown += t) } });
    const answer = io.readPassphrase('new');
    input.write('secret-pass');
    input.write('\u007fs\r');
    expect(await answer).toBe('secret-pass');
    expect(shown).toBe('vault.cli.passphrase_new: \n');
    expect(raw).toEqual([true, false]);
  });
});
