import { describe, expect, it } from 'vitest';
import { entry } from './test-entry';
import { announces } from './toasts';

const on = { path: '/home', settings: {} };

describe('which new items the window announces (L25 §5.8, §5.10)', () => {
  it('announces a kind that is switched on', () => {
    expect(announces(entry({ kind: 'failed' }), on)).toBe(true);
    const off = { ...on, settings: { 'notifications.failed': false } };
    expect(announces(entry({ kind: 'failed' }), off)).toBe(false);
    expect(announces(entry({ kind: 'decision' }), off)).toBe(true);
  });
  it('stays quiet about a notice, a read item and what is in view', () => {
    expect(announces(entry({ kind: 'notice' }), on)).toBe(false);
    expect(announces(entry({ read: true }), on)).toBe(false);
    const chat = entry({ kind: 'decision', href: '/chat/nova?message=msg_1' });
    expect(announces(chat, { ...on, path: '/chat/nova' })).toBe(false);
    expect(announces(chat, { ...on, path: '/chat/sage' })).toBe(true);
    expect(announces(chat, { ...on, path: '/inbox' })).toBe(false);
  });
});
