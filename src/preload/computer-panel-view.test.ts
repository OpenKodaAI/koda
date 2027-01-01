// @vitest-environment jsdom
import type { Approval } from '@koda/contracts/entities/approval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPanelView, type Wanted } from './computer-panel-view';

const APPROVAL = 'apr_01J00000000000000000000001';
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const base = {
  id: APPROVAL,
  kind: 'tool',
  state: 'pending',
  toolName: 'click',
  target: 'Mail',
  reasonCodes: ['rule_ask'],
  details: {
    rows: [{ labelKey: 'guardrails.detail.command', value: '<img src=x onerror=alert(1)>' }],
    external: false,
    global: false,
  },
  options: ['allow-once', 'always-allow', 'deny'],
  alwaysOffered: false,
} as unknown as Approval;

describe('the panel', () => {
  let approval: Approval;
  const answers: unknown[][] = [];
  const heights: number[] = [];
  let answer: () => Promise<unknown>;
  const view = () =>
    createPanelView({
      root: document.body,
      words: async (wanted: Wanted[]) =>
        wanted.map(({ key, params }) => [key, ...Object.values(params ?? {})].join(' ')),
      approval: async () => approval,
      answer: (...args) => {
        answers.push(args);
        return answer();
      },
      height: (px) => void heights.push(px),
      now: () => ({ epoch: 50_000, monotonic: 1_000 }),
    });
  /** What the page gets for a press of a person. jsdom cannot make a trusted event. */
  const press = (name: string, over: Partial<MouseEvent> = {}) => {
    const button = document.querySelector<HTMLButtonElement>(`[data-answer=${name}]`);
    const event = new MouseEvent('click', { detail: 1 });
    const seen = new Proxy(event, {
      get: (target, key) => {
        const facts: Record<PropertyKey, unknown> = { isTrusted: true, timeStamp: 900, ...over };
        return key in facts ? facts[key] : Reflect.get(target, key, target);
      },
    });
    for (const listener of listeners.get(button as HTMLElement) ?? []) listener(seen);
  };
  const listeners = new Map<EventTarget, ((event: Event) => void)[]>();

  beforeEach(() => {
    approval = base;
    answers.length = 0;
    heights.length = 0;
    answer = async () => ({});
    document.body.replaceChildren();
    const add = HTMLElement.prototype.addEventListener;
    vi.spyOn(HTMLElement.prototype, 'addEventListener').mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<typeof add>
    ) {
      listeners.set(this, [...(listeners.get(this) ?? []), args[1] as (event: Event) => void]);
      add.apply(this, args);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows what the approval holds, as text', async () => {
    await view().show({ ids: [APPROVAL], agentName: 'Nova' });
    expect(document.querySelector('img')).toBeNull();
    const text = document.body.textContent;
    for (const part of [
      'pending.approval.tool click',
      'computer.desktop.approval_title Nova',
      'pending.target.default Mail',
      'guardrails.reason.rule_ask',
      '<img src=x',
    ])
      expect(text).toContain(part);
    expect([...document.querySelectorAll('button')].map((b) => b.dataset['answer'])).toEqual([
      'allow-once',
      'deny',
    ]);
  });

  it('L23 AC 36: sends the time of the press, and takes no key and no click of a script', async () => {
    await view().show({ ids: [APPROVAL], agentName: 'Nova' });
    document.querySelector<HTMLButtonElement>('[data-answer=allow-once]')?.click();
    press('allow-once', { isTrusted: false });
    press('allow-once', { detail: 0 });
    expect(answers).toEqual([]);
    press('allow-once');
    press('deny');
    expect(answers).toEqual([[APPROVAL, 'allow-once', 49_900]]);
    await settle();
    expect(document.body.childElementCount).toBe(0);
    expect(heights.at(-1)).toBe(0);
  });

  it('says that an answer did not arrive, and lets the person press again', async () => {
    await view().show({ ids: [APPROVAL], agentName: 'Nova' });
    answer = () => Promise.reject(new Error('canary'));
    press('deny');
    await settle();
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'computer.desktop.approval_failed',
    );
    expect(document.body.textContent).not.toContain('canary');
    answer = async () => ({});
    press('deny');
    expect(answers).toHaveLength(2);
  });

  it('shows nothing for an approval that was answered elsewhere', async () => {
    approval = { ...base, state: 'answered' };
    await view().show({ ids: [APPROVAL], agentName: 'Nova' });
    expect(heights).toEqual([0]);
  });
});
