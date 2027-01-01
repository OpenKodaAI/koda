import { describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { fakeHostBridge } from '../api/testing';
import { createExternalOpener } from './external-url';

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('external URLs (L03 §5.12, R93)', () => {
  it('L03 AC 51: a refused URL fails net.blocked_scheme and main receives no os.openExternal call', async () => {
    const bridge = fakeHostBridge({ 'os.openExternal': () => ({ ok: true }) });
    const open = createExternalOpener(bridge);
    for (const url of [
      'file:///tmp/x',
      'smb://h/s',
      'javascript:alert(1)',
      'data:text/html,hi',
      'koda-custom://x',
      'https://u:p@h/',
    ]) {
      expect(await codeOf(open(url, 'link'))).toBe('net.blocked_scheme');
    }
    expect(await codeOf(open('http://example.com', 'server'))).toBe('net.blocked_scheme');
    expect(bridge.calls).toHaveLength(0);
  });

  it('L03 AC 51: an allowed URL is passed to main with its source', async () => {
    const bridge = fakeHostBridge({ 'os.openExternal': () => ({ ok: true }) });
    const open = createExternalOpener(bridge);
    await open('https://h/', 'server');
    await open('http://127.0.0.1:8080/', 'server');
    await open('http://example.com', 'link');
    await open('mailto:ada@example.com', 'link');
    expect(bridge.calls.map((c) => c.params)).toEqual([
      { url: 'https://h/', source: 'server' },
      { url: 'http://127.0.0.1:8080/', source: 'server' },
      { url: 'http://example.com', source: 'link' },
      { url: 'mailto:ada@example.com', source: 'link' },
    ]);
  });
});
