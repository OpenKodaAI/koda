import { createHash } from 'node:crypto';
import { PassThrough, type Readable } from 'node:stream';
import { it } from 'vitest';
import { marked } from '../../src/core/hosts/posix/marked';
import { WINDOWS_COMMAND, windowsLine } from '../../src/core/hosts/script/windows';
import { afterFirstLine, framed } from '../../src/core/hosts/windows/frames';
import { psList, psq } from '../../src/core/hosts/windows/shell';
import { batchArguments, isBatchInvocation } from '../../src/core/processes/windows-batch';
import { hasPowerShell, startProgram } from '../fake-windows';
import { expect, fc, holds, pieces, textWith } from './support';

/** Texts for Windows and the frames of its helper, both ways (L24b §5.6, §5.30). */

const SIGNS = [
  "'",
  '"',
  '\u2018',
  '\u2019',
  '\u201a',
  '\u201b',
  '\\',
  '%',
  '!',
  '^',
  '&',
  '$',
  '`',
];
const text = textWith([...SIGNS, ' ', '\n', '%PATH%', '\\\\', '""']).filter(
  (value) => !value.includes('\0'),
);

/** A text of single quotes as PowerShell reads it: any kind of quote ends it, two of them are one. */
function single(line: string): string | undefined {
  const QUOTE = /['\u2018\u2019\u201a\u201b]/;
  let read = '';
  for (let at = 1; at < line.length; at += 1) {
    const sign = line[at] ?? '';
    if (!QUOTE.test(sign)) read += sign;
    else if (QUOTE.test(line[at + 1] ?? '')) {
      read += sign;
      at += 1;
    } else return at === line.length - 1 ? read : undefined;
  }
  return undefined;
}

it('PowerShell: a text in quotes is read as it was, and nothing of it is a program', async () => {
  await holds(
    fc.property(text, (value) => {
      expect(single(psq(value))).toBe(value);
    }),
  );
});

it.runIf(hasPowerShell)(
  'PowerShell itself reads a list of any texts',
  async () => {
    const texts = fc.array(
      text.filter((value) => !/\p{Surrogate}/u.test(value)),
      { minLength: 200, maxLength: 200 },
    );
    await holds(
      fc.property(texts, async (values) => {
        const shell = startProgram(undefined, WINDOWS_COMMAND, { cwd: process.cwd(), env: {} });
        const output = all(shell.stdout);
        const one = '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($one))';
        shell.stdin.end(windowsLine(`foreach($one in ${psList(values)}){${one}}`));
        const stdout = (await output).toString();
        const read = stdout.split(/\r?\n/).slice(0, values.length);
        expect(read.map((one) => Buffer.from(one, 'base64').toString('utf8'))).toEqual(values);
      }),
      5,
    );
  },
  110_000,
);

/** What a program gets of a line: `cmd.exe` drops `%cd:~,%`, then `CommandLineToArgvW` reads it. */
function argumentsOf(line: string): string[] {
  const inner = line.slice(1, -1).replaceAll('%%cd:~,%', '%');
  const found: string[] = [];
  let word = '';
  let open = false;
  let inQuotes = false;
  for (let at = 0; at < inner.length; at += 1) {
    const slashes = /^\\*/.exec(inner.slice(at))?.[0].length ?? 0;
    if (slashes > 0) {
      const quote = inner[at + slashes] === '"';
      word += '\\'.repeat(quote ? Math.floor(slashes / 2) : slashes);
      at += slashes - 1;
      if (quote && slashes % 2 === 1) {
        word += '"';
        at += 1;
      }
      open = true;
    } else if (inner[at] === '"') {
      if (inQuotes && inner[at + 1] === '"') {
        word += '"';
        at += 1;
      } else inQuotes = !inQuotes;
      open = true;
    } else if (inner[at] === ' ' && !inQuotes) {
      if (open) found.push(word);
      word = '';
      open = false;
    } else {
      word += inner[at] ?? '';
      open = true;
    }
  }
  return open ? [...found, word] : found;
}

it('cmd.exe: every text of a batch file comes back, or the line is refused', async () => {
  const file = 'C:\\tools\\run.cmd';
  await holds(
    fc.property(fc.array(text, { maxLength: 5 }), (values) => {
      const args = batchArguments(file, values);
      if (values.some((value) => /[\r\n]/.test(value))) {
        expect(args).toBeUndefined();
        return;
      }
      const line = args?.at(-1) ?? '';
      expect(argumentsOf(line)).toEqual([file, ...values]);
      expect(
        isBatchInvocation({ command: 'C:\\Windows\\System32\\cmd.exe', args: args ?? [] }),
      ).toBe(true);
      // A sign of cmd.exe counts only outside of quotes, so none of them may stand there.
      const outside = line.slice(1, -1).replace(/"(?:[^"]|"")*"/g, '');
      expect(outside.trim()).toBe('');
    }),
  );
});

it('frames: the line of a script holds its bytes and says how many', async () => {
  await holds(
    fc.property(text, (script) => {
      const [length, bytes = '', hash] = windowsLine(script).trimEnd().split(':');
      const read = Buffer.from(bytes, 'base64');
      expect(read.length).toBe(Number(length));
      expect(read.subarray(-Buffer.byteLength(script)).toString()).toBe(
        Buffer.from(script).toString(),
      );
      expect(createHash('sha256').update(read).digest('hex').toUpperCase()).toBe(hash);
    }),
  );
});

it('frames: all bytes for the helper come back, and each frame says how long it is', async () => {
  await holds(
    fc.property(fc.uint8Array({ maxLength: 10_000, size: 'max' }), (data) => {
      const frames = framed(data).split('\n').slice(0, -1);
      const parts = frames.map((frame) => {
        const [, length, body = ''] = /^D(\d{4}):([A-Za-z0-9+/=]+)$/.exec(frame) ?? [];
        expect(body.length).toBe(Number(length));
        return Buffer.from(body, 'base64');
      });
      expect(Buffer.concat(parts).equals(data)).toBe(true);
    }),
  );
});

async function all(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}
const cut = (bytes: Uint8Array) => pieces(bytes).map((chunks) => ({ bytes, chunks }));
const noise = textWith(['koda', '\n', '\r', 'k', 'o', 'd', 'a'], 12);

it('frames: the first line of the helper is dropped wherever the bytes are cut', async () => {
  const output = noise.map((value) => new TextEncoder().encode(value)).chain(cut);
  await holds(
    fc.property(output, async ({ bytes, chunks }) => {
      const source = new PassThrough();
      const rest = all(source.pipe(afterFirstLine()));
      for (const chunk of chunks) source.write(chunk);
      source.end();
      const at = Buffer.from(bytes).indexOf(10);
      expect((await rest).equals(at === -1 ? Buffer.alloc(0) : bytes.subarray(at + 1))).toBe(true);
    }),
  );
});

it('frames: what the script of a host says and what its command prints never mix', async () => {
  const MARK = 'koda-mark';
  const part = fc.oneof(
    fc.record({ say: fc.stringMatching(/^[a-z0-9]{0,8}$/) }),
    // The random word of the mark is in no output.
    noise.filter((value) => !value.includes(MARK)).map((print) => ({ print })),
  );
  const output = fc.tuple(noise, fc.array(part, { maxLength: 8 })).chain(([before, parts]) => {
    const text = parts.map((one) => ('say' in one ? `${MARK} ${one.say}\n` : one.print)).join('');
    return cut(new TextEncoder().encode(`${before}${text}`)).map(({ chunks }) => ({
      parts,
      chunks,
    }));
  });
  await holds(
    fc.property(output, async ({ parts, chunks }) => {
      const source = new PassThrough();
      const said: string[] = [];
      const printed = all(marked(source, MARK, (words) => void said.push(words)));
      for (const chunk of chunks) source.write(chunk);
      source.end();
      const first = parts.findIndex((one) => 'say' in one);
      expect((await printed).toString()).toBe(
        first === -1
          ? ''
          : Buffer.from(
              parts
                .slice(first)
                .map((one) => ('print' in one ? one.print : ''))
                .join(''),
            ).toString(),
      );
      expect(said).toEqual(parts.flatMap((one) => ('say' in one ? [one.say] : [])));
    }),
  );
});
