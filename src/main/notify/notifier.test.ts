import { describe, expect, it, vi } from 'vitest';
import type { BridgeParams } from '@koda/contracts/host-bridge';
import { FakeMainClock } from '../fake-core.test-support';
import { mainStrings } from '../strings';
import { ANSWER_MS, BODY_MAX, createNotifier, KEPT, TITLE_MAX } from './notifier';
import { noticeText } from './texts';

type Options = Parameters<Parameters<typeof createNotifier>[0]['surface']['create']>;

function setup(locale = 'en', supported = true) {
  const made: { options: Options[0]; on: Options[1]; open: boolean }[] = [];
  const events: string[] = [];
  const clock = new FakeMainClock();
  const notifier = createNotifier({
    clock,
    strings: mainStrings(locale),
    surface: {
      supported: () => supported,
      create(options, on) {
        const one = { options, on, open: false };
        made.push(one);
        return { show: () => void (one.open = true), close: () => void (one.open = false) };
      },
    },
    open: (route) => events.push(`open ${route}`),
    clicked: (id) => events.push(`clicked ${id}`),
  });
  return { notifier, made, events, clock };
}
const notice = (
  fields: Partial<BridgeParams<'notify.show'>> = {},
): BridgeParams<'notify.show'> => ({
  id: 'inb_1',
  titleKey: 'inbox.run_failed',
  titleParams: { agent: 'Ada' },
  href: '/chat/cnv_1',
  silent: true,
  ...fields,
});

describe('OS notifications', () => {
  it('L25 §5.9: says it in the language of the app, with an error code as its body', async () => {
    for (const [locale, title] of [
      ['en', "Ada's run failed"],
      ['pt-BR', 'A execução de Ada falhou'],
    ] as const) {
      const { notifier, made } = setup(locale);
      const shown = notifier.show(notice({ bodyKey: 'agent.archived' }));
      made[0]?.on.show();
      await shown;
      expect(made[0]?.options).toMatchObject({ title, silent: true });
      expect(made[0]?.options.body).toMatch(locale === 'en' ? /archived/ : /arquivado/);
    }
  });

  it('never shows a key, and cuts what is too long', () => {
    const { notifier, made } = setup();
    void notifier.show(notice({ titleKey: 'inbox.nobody_knows', bodyKey: 'nor.this' }));
    void notifier.show(notice({ id: 'b', titleParams: { agent: 'A'.repeat(90) } }));
    expect(made[0]?.options).toMatchObject({ title: 'Koda', body: '' });
    expect([...(made[1]?.options.title ?? '')]).toHaveLength(TITLE_MAX);
    void notifier.show(notice({ id: 'c', bodyText: '😀'.repeat(BODY_MAX) }));
    expect([...(made[2]?.options.body ?? '')]).toHaveLength(BODY_MAX);
  });

  it('L25 §6: a refusal of the system is `core.no_host` with `os-denied`', async () => {
    const { notifier, made } = setup();
    const shown = notifier.show(notice());
    made[0]?.on.failed();
    await expect(shown).rejects.toMatchObject({ code: 'core.no_host', detail: 'os-denied' });
    await expect(setup('en', false).notifier.show(notice())).rejects.toMatchObject({
      detail: 'os-denied',
    });
  });

  it('a system that says nothing has shown it', async () => {
    const { notifier, made, clock } = setup();
    const settled = vi.fn();
    void notifier.show(notice()).then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    clock.advance(ANSWER_MS);
    await vi.waitFor(() => expect(settled).toHaveBeenCalled());
    made[0]?.on.failed();
  });

  it('the same id replaces, a withdrawal closes, and a click opens the route first', () => {
    const { notifier, made, events } = setup();
    void notifier.show(notice());
    void notifier.show(notice());
    expect(made.map(({ open }) => open)).toEqual([false, true]);
    notifier.withdraw('inb_1');
    expect(made[1]?.open).toBe(false);
    notifier.withdraw('unknown');
    void notifier.show(notice());
    made[2]?.on.click();
    expect(events).toEqual(['open /chat/cnv_1', 'clicked inb_1']);
    expect(made[2]?.open).toBe(false);
  });

  it('forgets the oldest ones and leaves them with the system', () => {
    const { notifier, made } = setup();
    for (let n = 0; n <= KEPT; n += 1) void notifier.show(notice({ id: `n${n.toString()}` }));
    notifier.withdraw('n0');
    notifier.withdraw('n1');
    expect(made.map(({ open }) => open).slice(0, 3)).toEqual([true, false, true]);
  });
});

it('L25 §5.9: names what the notice knows, and shows no variable to a person', () => {
  const say = (key: string, params = {}) => noticeText(mainStrings('en'), key, params);
  expect(say('provider.timeout', { provider: 'OpenAI' })).toBe('OpenAI took too long to answer.');
  expect(say('provider.timeout')).toBe('The provider took too long to answer.');
});

it('a parameter named like a method is not a parameter', () => {
  expect(noticeText(mainStrings('en'), 'inbox.run_failed')).toContain('…');
  expect(noticeText(mainStrings('en'), 'inbox.constructor')).toBeUndefined();
  expect(noticeText(mainStrings('en'), 'inbox')).toBeUndefined();
});
