import type { MessageBlockEntity } from '../../src/contracts/entities/message-blocks';
import type { RandomSource } from '../../src/core/kernel';
import { idOf } from './spec';

type Block = Extract<MessageBlockEntity, { type: 'text' | 'code' | 'work' | 'diff' | 'table' }>;

/** The word at a place of the frequency list. The first ones are in most texts, as in a language. */
export function wordAt(rank: number): string {
  let out = '';
  for (let rest = rank + 1; rest > 0; rest = Math.floor(rest / 20))
    out += 'bcdfghjklmnpqrstvwxz'.charAt(rest % 20) + 'aeiou'.charAt(rest % 5);
  return out;
}

export function createContent(random: RandomSource) {
  const upTo = (n: number) => Math.floor(random() * n);
  const word = () => wordAt(Math.floor(8_000 * random() ** 4));
  const words = (count: number) => Array.from({ length: count }, word).join(' ');
  const sentence = () => {
    const text = words(6 + upTo(12));
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  };
  const paragraph = () => Array.from({ length: 2 + upTo(3) }, sentence).join(' ');
  let calls = 0;

  function text(): Block {
    const list =
      random() < 0.25 ? `\n\n- **${word()}** ${words(5)}\n- \`${word()}\` ${words(6)}` : '';
    return { type: 'text', markdown: `${paragraph()}${list}` };
  }
  function code(): Block {
    const lines = Array.from(
      { length: 8 + upTo(24) },
      (_, i) => `const ${word()}${String(i)} = ${word()}(${String(upTo(900))}, '${word()}');`,
    );
    return { type: 'code', language: 'ts', code: lines.join('\n'), filename: `src/${word()}.ts` };
  }
  function work(): Block {
    return {
      type: 'work',
      durationSeconds: 5 + upTo(90),
      status: 'done',
      calls: Array.from({ length: 5 }, () => ({
        id: idOf('tol', ++calls),
        kind: 'read' as const,
        label: 'Read',
        target: `src/${word()}/${word()}.ts`,
        status: 'done' as const,
        output: words(40),
      })),
    };
  }
  function diff(): Block {
    const path = `src/${word()}.ts`;
    const lines = Array.from({ length: 24 }, (_, i) => {
      const at = i + 1;
      const content = `  ${words(5)};`;
      if (i % 6 === 2) return { kind: 'del' as const, oldNumber: at, content };
      if (i % 6 === 3) return { kind: 'add' as const, newNumber: at, content };
      return { kind: 'context' as const, oldNumber: at, newNumber: at, content };
    });
    return {
      type: 'diff',
      file: {
        path,
        status: 'modified',
        language: 'ts',
        added: 4,
        removed: 4,
        hunks: [{ header: '@@ -1,20 +1,20 @@', lines }],
      },
    };
  }
  function table(): Block {
    return {
      type: 'table',
      columns: [word(), word(), word()],
      rows: Array.from({ length: 6 }, () => [words(2), words(3), String(upTo(1_000))]),
    };
  }

  /** The mix of the long conversation: 60 % text, 15 % code, 10 % work, 5 % diff, 10 % other. */
  function mixed(n: number): Block {
    const place = (n * 7) % 20;
    if (place < 12) return text();
    if (place < 15) return code();
    if (place < 17) return work();
    return place < 18 ? diff() : table();
  }
  return { mixed, text, words, sentence, upTo };
}
