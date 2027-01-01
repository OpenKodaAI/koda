import type { TakeoverInput } from '@/services';

/**
 * Sends the input of the person in order, one at a time. While one is on its way, moves of the
 * pointer melt into the last one and wheels add up, so a slow link does not fall behind. After an
 * error the rest is thrown away: the page did not get what came before it.
 */
export class InputQueue {
  private waiting: TakeoverInput[] = [];
  private busy = false;

  constructor(private readonly send: (input: TakeoverInput) => Promise<boolean>) {}

  push(input: TakeoverInput): void {
    const last = this.waiting.at(-1);
    const merged = last && merge(last, input);
    if (merged) this.waiting[this.waiting.length - 1] = merged;
    else this.waiting.push(input);
    void this.drain();
  }

  clear(): void {
    this.waiting = [];
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (let next = this.waiting.shift(); next; next = this.waiting.shift())
      if (!(await this.send(next))) this.clear();
    this.busy = false;
  }
}

const limit = (value: number) => Math.min(Math.max(value, -10_000), 10_000);

function merge(last: TakeoverInput, next: TakeoverInput): TakeoverInput | undefined {
  if (last.kind === 'mouse' && next.kind === 'mouse' && last.type === 'move')
    return next.type === 'move' ? next : undefined;
  if (last.kind === 'wheel' && next.kind === 'wheel')
    return {
      ...next,
      deltaX: limit(last.deltaX + next.deltaX),
      deltaY: limit(last.deltaY + next.deltaY),
    };
  return undefined;
}
