import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { createDeskHost } from './host';
import type { DeskPipe } from './pipe';

/** A `koda-desk` that says what a test wants, for the tests of this folder. */

export const READY = '{"event":"ready","protocol":1}\n';
export const SCREENS = [{ name: 'DP-1', primary: true, x: 0, y: 0, width: 2, height: 2 }];

const word = (value: number) =>
  [value >>> 24, value >>> 16, value >>> 8, value].map((b) => b & 255);
export const file = (width: number, height: number, ...body: number[]) =>
  Uint8Array.from([
    ...[...Buffer.from('qoif'), ...word(width), ...word(height), 3, 0],
    ...body,
    ...[0, 0, 0, 0, 0, 0, 0, 1],
  ]);

export type Asked = { id: number; op: string } & Record<string, unknown>;

export function rig(
  answer: (asked: Asked) => unknown = () => null,
  first = READY,
  more: Pick<Parameters<typeof createDeskHost>[0], 'asksPerson'> = {},
) {
  const { clock } = testKernel();
  const asked: Asked[] = [];
  const pipes: { out: PassThrough; closed: boolean }[] = [];
  const open = vi.fn((): Promise<DeskPipe> => {
    const [stdin, out] = [new PassThrough(), new PassThrough()];
    const one = { out, closed: false };
    pipes.push(one);
    stdin.on('data', (data: Buffer) => {
      for (const line of data.toString().trim().split('\n')) {
        const request = JSON.parse(line) as Asked;
        asked.push(request);
        const said = answer(request);
        if (said === undefined) continue;
        if (said instanceof Uint8Array) {
          out.write(JSON.stringify({ id: request.id, ok: true, value: { bytes: said.length } }));
          out.write('\n');
          // A picture comes in pieces, and another line can follow it at once.
          out.write(said.subarray(0, 5));
          out.write(said.subarray(5));
        } else if (typeof said === 'string') out.write(said);
        else out.write(JSON.stringify({ id: request.id, ok: true, value: said }) + '\n');
      }
    });
    if (first) out.write(first);
    return Promise.resolve({ stdin, stdout: out, close: () => void (one.closed = true) });
  });
  const host = createDeskHost({ clock, open, locale: () => 'pt-BR', ...more });
  const lost = vi.fn();
  host.onDriverLost(lost);
  const last = () => pipes.at(-1)!;
  const show = () =>
    host.call('computer.indicator.show', {
      ...{ sessionId: 'cus_00000000000000000000000000' as never, displayId: 'DP-1' },
      ...{ agentName: 'Ada', actionKey: null },
    });
  return { clock, asked, open, host, lost, last, show };
}
export const ops = (asked: Asked[]) => asked.map(({ op }) => op);
const known: Record<string, unknown> = {
  displays: SCREENS,
  open: {},
  activity: { cursor: { x: 1, y: 1 }, injectedAgoMs: 40, personAgoMs: null },
};
export const usual = ({ op }: Asked) => known[op] ?? null;
